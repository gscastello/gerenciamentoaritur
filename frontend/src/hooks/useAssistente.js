// src/hooks/useAssistente.js
//
// Estado da conversa com o assistente da equipe (issue #288). A conversa fica
// na sessão do navegador (troca de aba não apaga). Cada cartão guarda só o que o servidor
// devolveu (proposta_id, estado, expira_em, texto): nada executável. O estado é o do servidor:
// aguardando → executando → concluida | falhou | expirada | recusada | substituida.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  cartaoComEstadoDoServidor,
  cartaoDaDecisao,
  cartaoRestaurado,
  marcarSubstituidas,
} from "../domain/assistente";
import { EVENTS, emit } from "../observability/events";
import { assistenteService } from "../services/assistenteService";
import { useAsyncAction } from "./useAsyncAction";

const CHAVE = "assistente.conversa.v1";
let proximoId = 1;
const novoId = () => `m${Date.now().toString(36)}${proximoId++}`;

function lerSessao() {
  try {
    const bruto = window.sessionStorage.getItem(CHAVE);
    const lista = bruto ? JSON.parse(bruto) : [];
    return Array.isArray(lista)
      ? lista.map((m) => (m.acoes ? { ...m, acoes: m.acoes.map(cartaoRestaurado) } : m))
      : [];
  } catch {
    return [];
  }
}

function gravarSessao(lista) {
  try {
    window.sessionStorage.setItem(CHAVE, JSON.stringify(lista.slice(-60)));
  } catch {
    /* sessão cheia ou bloqueada: a conversa só não sobrevive à troca de aba */
  }
}

/** Texto que vai para o modelo: a fala e, nas respostas, o que foi proposto e o que aconteceu. */
function paraOModelo(m) {
  if (m.papel === "usuario")
    return { papel: "usuario", texto: [m.texto, m.contexto].filter(Boolean).join("\n") };
  const propostas = (m.acoes ?? [])
    .map(
      (a) =>
        `[proposta ${a.estado ?? "aguardando"}: ${a.descricao}${a.resultado ? ` — ${a.resultado}` : ""}]`,
    )
    .join("\n");
  return { papel: "assistente", texto: [m.texto, propostas].filter(Boolean).join("\n") };
}

export function useAssistente() {
  const [mensagens, setMensagens] = useState(lerSessao);
  const conversa = useAsyncAction(assistenteService.conversar);
  const ref = useRef(mensagens);
  ref.current = mensagens;

  useEffect(() => gravarSessao(mensagens), [mensagens]);

  const enviar = useCallback(
    async (
      texto,
      { contexto = null, pendencia = null, novaConversa = false, repetir = false } = {},
    ) => {
      const fala = String(texto ?? "").trim();
      if ((!fala && !repetir) || conversa.loading) return null;
      const minha = { id: novoId(), papel: "usuario", texto: fala };
      if (contexto) minha.contexto = contexto;
      if (pendencia) minha.pendencia = pendencia;
      const antes = novaConversa ? [] : ref.current;
      const historico = repetir ? antes : [...antes, minha];
      setMensagens(historico);
      ref.current = historico;
      try {
        const r = await conversa.run(historico.map(paraOModelo));
        setMensagens((prev) =>
          marcarSubstituidas(
            [
              ...prev,
              {
                id: novoId(),
                papel: "assistente",
                texto: r.texto,
                em: Date.now(),
                correlationId: r.correlationId ?? null,
                rotas: r.rotas ?? [],
                acoes: (r.acoes ?? []).map((a) => ({
                  ...a,
                  id: a.proposta_id,
                  estado: a.estado ?? "aguardando",
                })),
                correcoes: r.correcoes ?? [],
              },
            ],
            r.substituidas,
          ),
        );
        return r;
      } catch {
        // o erro fica em conversa.error; a fala continua na tela para tentar de novo
        return null;
      }
    },
    [conversa],
  );

  const mudarAcao = useCallback((acaoId, patch) => {
    setMensagens((prev) =>
      prev.map((m) =>
        m.acoes?.some((a) => a.id === acaoId)
          ? { ...m, acoes: m.acoes.map((a) => (a.id === acaoId ? { ...a, ...patch } : a)) }
          : m,
      ),
    );
  }, []);

  const decidir = useCallback(
    async (acao, decisao) => {
      mudarAcao(acao.id, { estado: "executando", decisao, resultado: null, erro: null });
      try {
        const r = await assistenteService.decidir(acao.proposta_id, decisao);
        const novo = cartaoDaDecisao(r);
        emit(EVENTS.ASSISTENTE_DECISAO, {
          codigo: r.codigo,
          replay: r.replay,
          estado: novo.estado,
        });
        mudarAcao(acao.id, {
          ...novo,
          decisao: null,
          ...(novo.estado === "concluida" ? { concluidaEm: Date.now() } : {}),
        });
      } catch (err) {
        // sem resposta do servidor não se sabe se gravou: o cartão volta a aguardar e repetir é seguro (replay)
        const msg = err?.message ?? "Não consegui falar com o servidor.";
        emit(EVENTS.ASSISTENTE_DECISAO, { codigo: null, replay: false, estado: "aguardando" });
        mudarAcao(acao.id, {
          estado: "aguardando",
          decisao: null,
          erro: /Atualize o app/i.test(msg)
            ? msg
            : `${msg} Se já gravou, tocar de novo só mostra o resultado.`,
        });
      }
    },
    [mudarAcao],
  );

  const confirmar = useCallback((acao) => decidir(acao, "confirmar"), [decidir]);
  const descartar = useCallback((acao) => decidir(acao, "recusar"), [decidir]);

  /** Relê no banco o estado dos cartões abertos. Falha de leitura não muda nada. */
  const sincronizarEstados = useCallback(async () => {
    const abertos = ref.current
      .flatMap((m) => m.acoes ?? [])
      .filter((a) => a.estado === "aguardando" || a.estado === "executando")
      .map((a) => a.proposta_id)
      .filter(Boolean);
    if (!abertos.length) return;
    let linhas;
    try {
      linhas = await assistenteService.estadosDasPropostas(abertos);
    } catch {
      return;
    }
    const porId = new Map(linhas.map((l) => [l.id, l]));
    const agora = Date.now();
    setMensagens((prev) =>
      prev.map((m) =>
        m.acoes?.length
          ? {
              ...m,
              acoes: m.acoes.map((a) => {
                const novo = cartaoComEstadoDoServidor(a, porId.get(a.proposta_id), agora);
                return novo !== a && novo.estado === "concluida"
                  ? { ...novo, concluidaEm: agora }
                  : novo;
              }),
            }
          : m,
      ),
    );
  }, []);

  useEffect(() => {
    const aoVoltar = () => document.visibilityState === "visible" && sincronizarEstados();
    document.addEventListener("visibilitychange", aoVoltar);
    return () => document.removeEventListener("visibilitychange", aoVoltar);
  }, [sincronizarEstados]);

  const limpar = useCallback(() => setMensagens([]), []);

  /** Registrou por engano: some do cartão e sai da fila do Claude. */
  const descartarCorrecao = useCallback(async (id) => {
    await assistenteService.descartarCorrecao(id);
    setMensagens((prev) =>
      prev.map((m) =>
        m.correcoes?.some((c) => c.id === id)
          ? { ...m, correcoes: m.correcoes.map((c) => (c.id === id ? { ...c, fora: true } : c)) }
          : m,
      ),
    );
  }, []);

  return {
    mensagens,
    enviar,
    descartarCorrecao,
    confirmar,
    descartar,
    limpar,
    sincronizarEstados,
    pensando: conversa.loading,
    erro: conversa.error,
  };
}
