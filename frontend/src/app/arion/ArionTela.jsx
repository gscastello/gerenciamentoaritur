// Tela ARION (issue #841, passo 3.4): compõe cabeçalho, boas-vindas, conversa, cartões, entrada e folhas.
// A conversa é a mesma da folha antiga (AssistenteProvider): "Usar o Assistente antigo" não perde nada.
// O que o personagem faz vem só de estadoDoPersonagem (domain/arion.js); a tela não decide regra.
import { AlertCircle } from "lucide-react";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import {
  correcaoRecusada,
  estadoDoPersonagem,
  horaEmFortaleza,
  mensagemDeFalha,
  nivelDeAutonomia,
  resumoCurto,
} from "../../domain/arion.js";
import { variaveisCss } from "../../domain/arionPaleta.js";
import {
  estadoDoCartao,
  propostaParaAVoz,
  respostaDaFala,
  textoParaFalar,
} from "../../domain/assistente.js";
import { useAreaVisivel } from "../../hooks/useAreaVisivel.js";
import { useLeituraEmVoz } from "../../hooks/useVoz.js";
import { FadeIn, Presence, useReducedMotion } from "../../ui/motion/index.js";
import { useConversaDoAssistente } from "../assistente/contexto.jsx";
import AcessosRapidos from "./AcessosRapidos.jsx";
import BoasVindas from "./BoasVindas.jsx";
import Cabecalho from "./Cabecalho.jsx";
import Controles from "./Controles.jsx";
import Conversa from "./Conversa.jsx";
import Entrada from "./Entrada.jsx";
import { HistoricoDoArion } from "./HistoricoDoArion.jsx";
import MemoriaDoArion from "./MemoriaDoArion.jsx";
import "./arion.css";

const CORRIGIR = "Corrija a proposta: ";
const JANELA_DO_DESTAQUE_MS = 4000; // a mesma de domain/arion.js ("respondendo" e "concluido")

const cartoesDe = (mensagens) => mensagens.flatMap((m) => m.acoes ?? []);

/** Próximo instante em que algo da tela muda sozinho: cartão que vence ou destaque que acaba. */
function proximaMudanca(mensagens, agora) {
  const instantes = [];
  for (const a of cartoesDe(mensagens)) {
    if (a.estado === "aguardando" && a.expira_em) instantes.push(new Date(a.expira_em).getTime());
    if (a.concluidaEm) instantes.push(a.concluidaEm + JANELA_DO_DESTAQUE_MS);
  }
  const ultima = mensagens.at(-1);
  if (ultima?.papel === "assistente" && ultima.em)
    instantes.push(ultima.em + JANELA_DO_DESTAQUE_MS);
  const futuros = instantes.filter((t) => Number.isFinite(t) && t > agora);
  return futuros.length ? Math.min(...futuros) : null;
}

export default function ArionTela({
  nome,
  papel,
  telas = [],
  pendencias = 0,
  onIr,
  onAbrirAntigo,
}) {
  const a = useConversaDoAssistente();
  const { mensagens, pensando, enviar, confirmar, descartar, limpar, sincronizarEstados } = a;
  const area = useAreaVisivel();
  const reduzir = useReducedMotion();
  const leitura = useLeituraEmVoz();
  const [voz, setVoz] = useState({ gravando: false, transcrevendo: false, nivel: 0 });
  const [erroVoz, setErroVoz] = useState(null);
  const [rascunho, setRascunho] = useState({ texto: "", n: 0 });
  const [corrigindo, setCorrigindo] = useState(null); // { id, resumo }: proposta que o próximo pedido corrige
  const [historico, setHistorico] = useState(false);
  const [controles, setControles] = useState(false);
  const [memoria, setMemoria] = useState(false);
  const [, reavaliar] = useReducer((n) => n + 1, 0);
  const fim = useRef(null);

  // ao abrir (voltar o foco da aba já é tratado no hook): confere os cartões abertos com o banco
  useEffect(() => {
    sincronizarEstados();
  }, [sincronizarEstados]);

  // cartão que vence ou destaque que acaba: reavalia na hora certa (o domínio já esconde botão vencido)
  useEffect(() => {
    const agora = Date.now();
    const quando = proximaMudanca(mensagens, agora);
    if (quando == null) return undefined;
    const t = setTimeout(
      () => {
        reavaliar();
        sincronizarEstados();
      },
      Math.min(quando - agora + 50, 2 ** 31 - 1),
    );
    return () => clearTimeout(t);
  }, [mensagens, sincronizarEstados]);

  // rola a conversa até o fim quando chega fala nova, enquanto pensa ou quando o teclado abre
  // biome-ignore lint/correctness/useExhaustiveDependencies: dispara pelas mudanças listadas
  useEffect(() => {
    if (!mensagens.length) return;
    fim.current?.scrollIntoView?.({ block: "end", behavior: reduzir ? "auto" : "smooth" });
  }, [mensagens.length, pensando, area?.comTeclado, reduzir]);

  // a correção só vale enquanto a proposta alvo segue aguardando
  const correcao =
    corrigindo &&
    cartoesDe(mensagens).some(
      (c) => c.proposta_id === corrigindo.id && estadoDoCartao(c) === "aguardando",
    )
      ? corrigindo
      : null;
  const idDaCorrecao = correcao?.id ?? null;

  const mandar = useCallback(
    async (texto, opcoes) => {
      setErroVoz(null);
      leitura.calar();
      const corrigeId = opcoes?.repetir ? null : idDaCorrecao;
      if (corrigeId) setCorrigindo(null);
      const r = await enviar(texto, corrigeId ? { ...opcoes, corrigeId } : opcoes);
      if (r && leitura.ligada) leitura.falar(textoParaFalar(r.texto, r.acoes));
    },
    [enviar, leitura, idDaCorrecao],
  );

  // o servidor recusou a correção (proposta já decidida): relê os cartões para a tela dizer a verdade
  useEffect(() => {
    if (correcaoRecusada(a.erro)) sincronizarEstados();
  }, [a.erro, sincronizarEstados]);

  // falou: "sim"/"não" decide a proposta aberta; o resto é um pedido
  const aoFalar = (fala) => {
    const proposta = propostaParaAVoz(mensagens);
    const resposta = proposta ? respostaDaFala(fala) : null;
    if (resposta === "sim") confirmar(proposta);
    else if (resposta === "nao") descartar(proposta);
    else mandar(fala);
  };

  const preencher = useCallback((texto) => setRascunho((r) => ({ texto, n: r.n + 1 })), []);
  const corrigir = useCallback(
    (acao) => {
      setCorrigindo({ id: acao.proposta_id, resumo: resumoCurto(acao.descricao) });
      preencher(CORRIGIR);
    },
    [preencher],
  );
  const falha = erroVoz ?? (a.erro && !pensando ? mensagemDeFalha(a.erro) : null);

  const agora = Date.now();
  const estado = estadoDoPersonagem({
    gravando: voz.gravando,
    transcrevendo: voz.transcrevendo,
    pensando,
    erro: falha,
    mensagens,
    agora,
  });
  const autonomia = voz.gravando
    ? { nivel: "consulta", texto: "Só consultando" }
    : nivelDeAutonomia({ pensando, mensagens, agora });
  const propostasAbertas = cartoesDe(mensagens).filter(
    (c) => estadoDoCartao(c, agora) === "aguardando",
  ).length;

  const baixo = area?.comTeclado
    ? `${Math.max(0, window.innerHeight - area.altura - area.topo) + 8}px`
    : "calc(var(--barra) + env(safe-area-inset-bottom) + 8px)";

  return (
    <section
      className="arion-tela ar-tela"
      style={{ ...variaveisCss(), "--ar-entrada-baixo": baixo }}
      aria-label="Arion"
      data-estado={estado}
    >
      <div className="ar-area-cabecalho">
        <Cabecalho
          estado={estado}
          autonomia={autonomia}
          nivelDeVoz={voz.nivel}
          onHistorico={() => setHistorico(true)}
          onControles={() => setControles(true)}
        />
      </div>
      <div className="ar-area-acessos">
        <AcessosRapidos
          telas={telas}
          papel={papel}
          onIr={onIr}
          onPreencher={preencher}
          onHistorico={() => setHistorico(true)}
          onMemoria={() => setMemoria(true)}
        />
      </div>
      <div className="ar-area-centro">
        <div className="ar-conversa">
          {mensagens.length === 0 ? (
            <BoasVindas
              nome={nome}
              papel={papel}
              pendencias={pendencias}
              propostasAbertas={propostasAbertas}
              hora={horaEmFortaleza()}
              onSugestao={mandar}
              onPreencher={preencher}
            />
          ) : (
            <Conversa
              mensagens={mensagens}
              onConfirmar={confirmar}
              onCorrigir={corrigir}
              corrigindoId={idDaCorrecao}
              onCancelar={descartar}
            />
          )}
          <div ref={fim} className="ar-fim" aria-hidden="true" />
        </div>
        <div className="ar-entrada">
          <Presence when={Boolean(falha)} duration={180}>
            {(est) => (
              <div role="alert" className="ar-falha" style={{ opacity: est === "entered" ? 1 : 0 }}>
                <AlertCircle size={18} aria-hidden="true" />
                <span className="ar-falha-texto">{falha}</span>
                {!erroVoz && !correcaoRecusada(a.erro) && (
                  <button
                    type="button"
                    className="ar-botao-2 btn-press"
                    onClick={() => mandar("", { repetir: true })}
                  >
                    Tentar de novo
                  </button>
                )}
                {erroVoz && (
                  <button
                    type="button"
                    className="ar-botao-2 btn-press"
                    onClick={() => setErroVoz(null)}
                  >
                    Dispensar
                  </button>
                )}
              </div>
            )}
          </Presence>
          <FadeIn>
            <Entrada
              pensando={pensando}
              valorInicial={rascunho}
              correcao={correcao}
              onCancelarCorrecao={() => setCorrigindo(null)}
              onEnviar={mandar}
              onFala={aoFalar}
              onErro={setErroVoz}
              onEstadoDaVoz={setVoz}
            />
          </FadeIn>
        </div>
      </div>
      <HistoricoDoArion
        aberta={historico}
        onFechar={() => setHistorico(false)}
        mensagens={mensagens}
      />
      <MemoriaDoArion
        aberta={memoria}
        onFechar={() => setMemoria(false)}
        papel={papel}
        onPedido={preencher}
      />
      <Controles
        aberta={controles}
        onFechar={() => setControles(false)}
        estado={estado}
        autonomia={autonomia}
        leitura={leitura.disponivel ? leitura : null}
        onNovaConversa={
          mensagens.length
            ? () => {
                limpar();
                setControles(false);
              }
            : null
        }
        onMemoria={() => {
          setControles(false);
          setMemoria(true);
        }}
        onAbrirAntigo={() => {
          setControles(false);
          onAbrirAntigo?.();
        }}
      />
    </section>
  );
}
