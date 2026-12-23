import { useAuth } from "../../auth/AuthProvider.jsx";
import {
  desempenhoDoPainel,
  pendentesDoPainel,
  podeVerDesempenho,
  sugestoesDoPainel,
} from "../../domain/arionDesempenho.js";
import { haQuantoTempo } from "../../domain/botAprendizado.js";
import { useArionDesempenho } from "../../hooks/useArionDesempenho.js";
import { mensagemAmigavel } from "../../lib/erros.js";
import { FadeIn, Skeleton, Stagger } from "../../ui/motion/index.js";
import { useAbrirAssistente } from "../assistente/contexto.jsx";
import { C, ErrorBanner } from "../tabShared.jsx";

// Desempenho do Arion (plano 5.5), só para o admin. Arion (WhatsApp) e Assistente (equipe) ficam separados; cada medida é
// número, "sem dados" ou "não medido: motivo", nunca 0 inventado. Recuperação e sugestões só PREPARAM: abrem o Arion com o
// pedido preenchido e a pessoa confirma o cartão lá. Nada aqui grava.

const Titulo = ({ children }) => (
  <div className="text-[13px] font-semibold mb-2" style={{ color: C.ink }}>
    {children}
  </div>
);

const Botao = ({ onClick, children, ...resto }) => (
  <button
    type="button"
    onClick={onClick}
    className="btn-press toque-at mt-2 text-xs px-3 py-2 rounded-md min-h-[44px]"
    style={{ background: C.panel, color: C.ink, border: `1px solid ${C.border}` }}
    {...resto}
  >
    {children}
  </button>
);

function Motor({ nome, testId, linhas }) {
  return (
    <div className="rounded-lg p-3 text-xs" style={{ background: C.panel2 }} data-testid={testId}>
      <div className="text-[13px] font-semibold mb-1" style={{ color: C.ink }}>
        {nome}
      </div>
      <dl className="m-0 space-y-1">
        {linhas.map((l) => (
          <div key={l.chave} className="flex flex-wrap justify-between gap-x-2">
            <dt style={{ color: C.inkSoft }}>{l.rotulo}</dt>
            <dd
              className="m-0 text-right"
              style={{ color: l.semDado ? C.inkFaint : C.ink, overflowWrap: "anywhere" }}
              data-semdado={l.semDado ? "sim" : "nao"}
            >
              {l.texto}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

const SemLeitura = () => (
  <div className="text-xs" style={{ color: C.inkSoft }}>
    Não foi possível ler este dado.
  </div>
);

export default function CartaoDesempenhoArion() {
  const { role } = useAuth();
  const admin = podeVerDesempenho(role);
  const { dados, carregando, erro, recarregar } = useArionDesempenho(7, { enabled: admin });
  const { abrir } = useAbrirAssistente();
  if (!admin) return null;

  const desempenho = desempenhoDoPainel(dados?.metricas);
  const pendentes = pendentesDoPainel(dados?.metricas, dados?.pendentes);
  const sugestoes = sugestoesDoPainel(dados?.sugestoes);
  // abre o Arion com o pedido na entrada: nada é enviado nem gravado até a pessoa mandar e confirmar o cartão
  const preparar = (texto) => abrir({ texto, preencher: true });

  return (
    <div className="mt-4" data-testid="arion-desempenho">
      <Titulo>Desempenho (7 dias)</Titulo>
      {carregando && !dados && (
        <div aria-label="Carregando o desempenho do Arion" className="grid sm:grid-cols-2 gap-3">
          <Skeleton height={180} />
          <Skeleton height={180} />
        </div>
      )}
      {erro && !dados && (
        <ErrorBanner onRetry={recarregar} className="mb-3">
          {mensagemAmigavel(erro, "Não foi possível ler o desempenho do Arion.")}
        </ErrorBanner>
      )}
      {dados && (
        <FadeIn>
          {desempenho ? (
            <Stagger className="grid sm:grid-cols-2 gap-3">
              <Motor nome="Arion (WhatsApp)" testId="arion-motor-arion" linhas={desempenho.arion} />
              <Motor
                nome="Assistente (equipe)"
                testId="arion-motor-assistente"
                linhas={desempenho.assistente}
              />
            </Stagger>
          ) : (
            <SemLeitura />
          )}

          <div className="mt-4" data-testid="arion-pendentes">
            <Titulo>Operações pendentes e interrompidas</Titulo>
            {pendentes ? (
              <>
                <dl
                  className="rounded-lg p-3 text-xs m-0 space-y-1"
                  style={{ background: C.panel2 }}
                >
                  {pendentes.contagens.map((c) => (
                    <div key={c.rotulo} className="flex flex-wrap justify-between gap-x-2">
                      <dt style={{ color: C.inkSoft }}>{c.rotulo}</dt>
                      <dd
                        className="m-0 text-right"
                        style={{ color: c.semDado ? C.inkFaint : C.ink, overflowWrap: "anywhere" }}
                      >
                        {c.texto}
                      </dd>
                    </div>
                  ))}
                </dl>
                {pendentes.itens.length === 0 ? (
                  <div className="text-xs mt-2" style={{ color: C.inkFaint }}>
                    Nenhuma operação, tarefa ou proposta parada agora.
                  </div>
                ) : (
                  <div className="space-y-2 mt-2">
                    {pendentes.itens.map((i) => (
                      <div
                        key={i.chave}
                        className="rounded-lg p-3 text-xs"
                        style={{ background: C.panel2 }}
                        data-testid="arion-pendente"
                      >
                        <div style={{ color: C.ink }}>
                          {i.titulo} · {i.motorRotulo}
                          {i.desde && (
                            <span style={{ color: C.inkFaint }}> · {haQuantoTempo(i.desde)}</span>
                          )}
                        </div>
                        <div style={{ color: C.inkSoft }}>Próximo passo: {i.passo}</div>
                        <Botao onClick={() => preparar(i.pedido)}>Preparar a recuperação</Botao>
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <SemLeitura />
            )}
          </div>

          <div className="mt-4" data-testid="arion-sugestoes">
            <Titulo>Sugestões do Arion</Titulo>
            {sugestoes.length === 0 ? (
              <div className="text-xs" style={{ color: C.inkFaint }}>
                Nenhuma sugestão agora: ainda não há amostra suficiente para sugerir algo.
              </div>
            ) : (
              <div className="space-y-2">
                {sugestoes.map((s) => (
                  <div
                    key={s.chave}
                    className="rounded-lg p-3 text-xs"
                    style={{ background: C.panel2 }}
                    data-testid="arion-sugestao"
                  >
                    <div style={{ color: C.ink }}>{s.titulo}</div>
                    <div style={{ color: C.inkSoft }}>{s.motivo}</div>
                    <Botao onClick={() => preparar(s.frase)}>Preparar com o Arion</Botao>
                  </div>
                ))}
              </div>
            )}
          </div>
        </FadeIn>
      )}
    </div>
  );
}
