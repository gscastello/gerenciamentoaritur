// Histórico do Arion (issue #841, passo 3.2): folha com o que a pessoa fez e pediu, em seções.
// Dados: grupos de propostas do servidor + conversas dos últimos 30 dias (só as dela) + a conversa desta sessão.
import { useEffect, useRef, useState } from "react";
import { historicoUnificado } from "../../domain/arion.js";
import { variaveisCss } from "../../domain/arionPaleta.js";
import { haQuantoTempo } from "../../domain/botAprendizado.js";
import { useArionHistorico } from "../../hooks/useArionHistorico.js";
import { FolhaDeBaixo } from "../../ui/FolhaDeBaixo.jsx";
import { FadeIn, Skeleton, Stagger } from "../../ui/motion/index.js";

const ESTADO_EM_PALAVRAS = {
  aguardando: "Esperando confirmação",
  executando: "Executando",
  concluida: "Concluída",
  falhou: "Não foi concluída",
  recusada: "Cancelada",
  expirada: "Expirou",
  substituida: "Substituída por outra proposta",
};

const SECOES = [
  ["pendentes", "Esperando confirmação"],
  ["operacoes", "Operações"],
  ["aprendizados", "Aprendizados"],
  ["erros", "Erros e interrupções"],
];

const dia = (iso, agora = new Date()) => {
  const [a, m, d] = String(iso).split("-").map(Number);
  const dif = Math.round(
    (Date.UTC(agora.getFullYear(), agora.getMonth(), agora.getDate()) - Date.UTC(a, m - 1, d)) /
      864e5,
  );
  if (dif === 0) return "Hoje";
  if (dif === 1) return "Ontem";
  return `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}`;
};

const hora = (iso) =>
  new Date(iso).toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Fortaleza",
  });

const titulo = (c) => c.mensagens?.find((m) => m.papel === "usuario")?.texto?.trim() || "Conversa";

function Secao({ id, nome, children }) {
  return (
    <section aria-labelledby={id} className="arion-hist-secao">
      <h3 id={id} className="arion-hist-titulo">
        {nome}
      </h3>
      {children}
    </section>
  );
}

function Item({ item }) {
  return (
    <li className="arion-hist-item">
      <p className="arion-hist-resumo">{item.resumo || "Sem descrição"}</p>
      {item.aviso && <p className="arion-hist-aviso">{item.aviso}</p>}
      <p className="arion-hist-meta">
        {ESTADO_EM_PALAVRAS[item.estado] ?? item.estado} · {haQuantoTempo(item.quando)}
      </p>
    </li>
  );
}

function Conversa({ c }) {
  const [aberta, setAberta] = useState(false);
  return (
    <li className="arion-hist-item arion-hist-item-conversa">
      <button
        type="button"
        className="arion-hist-linha btn-press"
        aria-expanded={aberta}
        onClick={() => setAberta((v) => !v)}
      >
        <span className="arion-hist-resumo">{titulo(c)}</span>
        <span className="arion-hist-meta">
          {hora(c.inicio)} · {c.origem === "voz" ? "por voz" : "por escrito"}
        </span>
      </button>
      {aberta && (
        <FadeIn as="ul" variant="fade" className="arion-hist-falas">
          {c.mensagens.map((m, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: mensagens vêm em ordem fixa
            <li key={i} className="arion-hist-fala" data-papel={m.papel}>
              <span className="arion-hist-meta">{m.papel === "usuario" ? "Você" : "Arion"}</span>
              <span>{m.texto}</span>
            </li>
          ))}
        </FadeIn>
      )}
    </li>
  );
}

function Esqueleto() {
  return (
    <output
      aria-label="Carregando o histórico"
      style={{ display: "grid" }}
      className="arion-hist-esqueleto"
    >
      {[0, 1, 2].map((i) => (
        <div key={i} className="arion-hist-item">
          <Skeleton height={16} width="80%" />
          <Skeleton height={12} width="45%" style={{ marginTop: 8 }} />
        </div>
      ))}
    </output>
  );
}

export function HistoricoDoArion({ aberta, onFechar, mensagens = [] }) {
  const { grupos, conversas, conversasOk, carregando, erro, recarregar } = useArionHistorico();
  const jaAbriu = useRef(false);
  useEffect(() => {
    // Releitura a cada abertura (a primeira já veio com a montagem).
    if (aberta && jaAbriu.current) recarregar();
    if (aberta) jaAbriu.current = true;
  }, [aberta, recarregar]);

  const h = historicoUnificado({ mensagens, grupos });
  const vazio = SECOES.every(([k]) => !h[k].length) && !conversas.length && !h.conversa.length;

  return (
    <FolhaDeBaixo aberta={aberta} onFechar={onFechar} titulo="Histórico" testId="arion-historico">
      <div
        className="arion-tela arion-hist"
        style={{ ...variaveisCss(), background: "var(--arion-superficie)" }}
      >
        {carregando ? (
          <Esqueleto />
        ) : erro ? (
          <div role="alert" className="arion-hist-vazio">
            <p>Não consegui carregar o histórico.</p>
            <button type="button" className="arion-hist-botao btn-press" onClick={recarregar}>
              Tentar de novo
            </button>
          </div>
        ) : (
          <Stagger>
            {!conversasOk && (
              <output className="arion-hist-aviso arion-hist-faixa" style={{ display: "block" }}>
                As conversas anteriores não puderam ser lidas agora. O resto do histórico está
                completo.
              </output>
            )}
            {vazio && <p className="arion-hist-vazio">Nada por aqui ainda</p>}
            {SECOES.map(
              ([k, nome]) =>
                h[k].length > 0 && (
                  <Secao key={k} id={`arion-hist-${k}`} nome={nome}>
                    <ul className="arion-hist-lista">
                      {h[k].map((item) => (
                        <Item key={item.id} item={item} />
                      ))}
                    </ul>
                  </Secao>
                ),
            )}
            {conversas.length > 0 && (
              <Secao id="arion-hist-anteriores" nome="Conversas anteriores">
                {conversas.map((d) => (
                  <div key={d.dia}>
                    <h4 className="arion-hist-dia">{dia(d.dia)}</h4>
                    <ul className="arion-hist-lista">
                      {d.conversas.map((c) => (
                        <Conversa key={c.correlation_id} c={c} />
                      ))}
                    </ul>
                  </div>
                ))}
              </Secao>
            )}
            {h.conversa.length > 0 && (
              <Secao id="arion-hist-esta" nome="Esta conversa">
                <ul className="arion-hist-lista">
                  {h.conversa.map((m, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: mensagens vêm em ordem fixa
                    <li key={i} className="arion-hist-item arion-hist-fala" data-papel={m.papel}>
                      <span className="arion-hist-meta">
                        {m.papel === "usuario" ? "Você" : "Arion"}
                      </span>
                      <span>{m.texto}</span>
                    </li>
                  ))}
                </ul>
              </Secao>
            )}
          </Stagger>
        )}
      </div>
    </FolhaDeBaixo>
  );
}
