import { Activity, RefreshCw } from "lucide-react";
import { useState } from "react";
import {
  resumoDeMensagens,
  resumoDeOperacoes,
  resumoDePedidos,
  resumoDeQualidade,
  rotuloDoModo,
  textoDaLatencia,
  textoDoPorcento,
} from "../../domain/arionPainel.js";
import { haQuantoTempo } from "../../domain/botAprendizado.js";
import { dolar } from "../../domain/custoDaIa.js";
import { useArionPainel } from "../../hooks/useArionPainel.js";
import { useSettings } from "../../hooks/useSettings.js";
import { mensagemAmigavel } from "../../lib/erros.js";
import { FadeIn, Skeleton, Stagger } from "../../ui/motion/index.js";
import { useAbrirAssistente } from "../assistente/contexto.jsx";
import { C, Card, ErrorBanner, Pill } from "../tabShared.jsx";
import CartaoBairrosSemMapeamento from "./CartaoBairrosSemMapeamento.jsx";
import CartaoDesempenhoArion from "./CartaoDesempenhoArion.jsx";
import CartaoExcecaoDePreco from "./CartaoExcecaoDePreco.jsx";

// Fase 6 do Arion 2.0: visão geral só de leitura. Cada cartão mostra o que o banco mede; o que
// ainda não é medido aparece dito, nunca como zero.

const ACAO = {
  criar: "Criar",
  alterar: "Alterar",
  cancelar: "Cancelar",
  espera: "Lista de espera",
};
const ESTADO_DA_OPERACAO = {
  falhou: "Falhou",
  interrompida: "Interrompida",
  parcialmente_concluida: "Parcial",
};

function Cartao({ titulo, testId, children, acao }) {
  return (
    <div className="rounded-lg p-3 text-xs" style={{ background: C.panel2 }} data-testid={testId}>
      <div className="text-[13px] font-semibold mb-1" style={{ color: C.ink }}>
        {titulo}
      </div>
      {children}
      {acao && (
        <button
          type="button"
          onClick={acao.onClick}
          className="btn-press toque-at mt-2 text-xs px-3 py-1.5 rounded-md"
          style={{ background: C.panel, color: C.ink, border: `1px solid ${C.border}` }}
        >
          {acao.rotulo}
        </button>
      )}
    </div>
  );
}

const Grande = ({ children, cor }) => (
  <div className="text-xl font-semibold" style={{ color: cor ?? C.ink }}>
    {children}
  </div>
);
const Linha = ({ children }) => <div style={{ color: C.inkSoft }}>{children}</div>;
const SemDadoNoPeriodo = () => <Linha>sem dado no período</Linha>;
const SemDado = () => <Linha>Não foi possível ler este dado.</Linha>;

function Esqueleto() {
  return (
    <div aria-label="Carregando o painel do Arion" className="grid sm:grid-cols-2 gap-3">
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <Skeleton key={i} height={96} />
      ))}
    </div>
  );
}

const PAPEIS_DA_TELA = [
  ["admin", "Administrador"],
  ["atendente", "Atendimento"],
  ["financeiro", "Financeiro"],
];

// Quem vê a tela ARION (chave `arion_tela`). Só admin grava (RLS); o admin sempre vê.
function QuemVeATela() {
  const cfg = useSettings();
  const [erro, setErro] = useState("");
  const papeis = cfg.arionTela;
  const alternar = async (papel) => {
    setErro("");
    const novos = papeis.includes(papel) ? papeis.filter((p) => p !== papel) : [...papeis, papel];
    try {
      await cfg.setArionTela(novos);
    } catch (e) {
      setErro(mensagemAmigavel(e, "Não foi possível salvar (só admin)."));
    }
  };
  return (
    <fieldset
      className="rounded-lg p-3 mb-3 border-0 m-0"
      style={{ background: C.panel2 }}
      data-testid="arion-quem-ve"
    >
      <legend className="text-[13px] font-semibold" style={{ color: C.ink }}>
        Quem vê a tela ARION
      </legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1 mt-1">
        {PAPEIS_DA_TELA.map(([papel, rotulo]) => (
          <label
            key={papel}
            className="flex items-center gap-2 text-xs min-h-[36px]"
            style={{ color: C.inkSoft }}
          >
            <input
              type="checkbox"
              checked={papel === "admin" || papeis.includes(papel)}
              disabled={papel === "admin" || cfg.saving || cfg.loading}
              onChange={() => alternar(papel)}
            />
            {rotulo}
          </label>
        ))}
      </div>
      {erro && (
        <ErrorBanner onDismiss={() => setErro("")} className="mt-2">
          {erro}
        </ErrorBanner>
      )}
    </fieldset>
  );
}

export default function SistemaArion({ modoAtendimento, onIrPara }) {
  const { dados, carregando, erro, recarregar } = useArionPainel(7);
  const { abrir: abrirAssistente } = useAbrirAssistente();
  const p = dados?.painel;
  const ops = resumoDeOperacoes(p?.operacoes);
  const pedidos = resumoDePedidos(p?.pedidos);
  const msgs = resumoDeMensagens(p?.mensagens);
  const latencia = textoDaLatencia(p?.latencia_s);
  const humano = dados?.tarefasComHumano;
  const custo = dados?.custo;
  const acerto = dados?.acerto;
  const correcoes = dados?.correcoesAbertas;
  const problemas = dados?.operacoesComProblema;
  const qual = dados?.qualidade;
  const q = resumoDeQualidade(qual?.valor);

  return (
    <Card>
      <div className="text-sm font-semibold flex items-center gap-2 mb-1">
        <Activity size={16} style={{ color: C.inkSoft }} /> Arion
        <button
          type="button"
          onClick={recarregar}
          aria-label="Atualizar o painel do Arion"
          className="btn-press toque-at ml-auto p-1.5 rounded-md"
          style={{ color: C.inkSoft }}
        >
          <RefreshCw size={14} />
        </button>
      </div>
      <p className="text-xs mb-3" style={{ color: C.inkSoft }}>
        Como o atendente automático está indo nos últimos 7 dias.
      </p>

      <QuemVeATela />

      {erro && (
        <ErrorBanner onRetry={recarregar} className="mb-3">
          {mensagemAmigavel(erro, "Não foi possível ler o painel do Arion.")}
        </ErrorBanner>
      )}

      {carregando && !p && <Esqueleto />}

      {p && (
        <FadeIn>
          <Stagger className="grid sm:grid-cols-2 gap-3">
            <Cartao titulo="Modo atual" testId="arion-modo">
              <Grande>{rotuloDoModo(modoAtendimento)}</Grande>
              <Linha>Quem está atendendo agora.</Linha>
            </Cartao>

            <Cartao titulo="Operações" testId="arion-operacoes">
              <Grande>{textoDoPorcento(ops.sucesso)}</Grande>
              <Linha>
                taxa de sucesso · {ops.concluidas} concluída(s), {ops.falhas} com falha,{" "}
                {ops.parciais} parcial(is)
                {ops.emAndamento > 0 && `, ${ops.emAndamento} em andamento`}
              </Linha>
              {ops.total === 0 && <Linha>Nenhuma operação no período.</Linha>}
            </Cartao>

            <Cartao titulo="Pedidos" testId="arion-pedidos">
              <Grande>{textoDoPorcento(pedidos.resolucao)}</Grande>
              <Linha>
                taxa de resolução · {pedidos.pendentes} pendente(s), {pedidos.rejeitados}{" "}
                rejeitado(s), {pedidos.comEquipe} com a equipe
              </Linha>
            </Cartao>

            <Cartao titulo="Atendimento" testId="arion-atendimento">
              <Grande>{textoDoPorcento(msgs.processadas)}</Grande>
              <Linha>
                das mensagens acompanhadas foram processadas · {msgs.concluidas} concluída(s),{" "}
                {msgs.ignoradas} ignorada(s), {msgs.emProcessamento} em processamento
              </Linha>
              <Linha>Última recebida: {haQuantoTempo(p.ultima_recebida)}</Linha>
              <Linha>Última concluída: {haQuantoTempo(p.ultima_concluida)}</Linha>
              <Linha>Tempo de resposta: {latencia ?? "sem amostra"}</Linha>
              {msgs.semEstado > 0 && (
                <Linha>
                  {msgs.semEstado} mensagem(ns) sem estado registrado ficam fora da conta.
                </Linha>
              )}
            </Cartao>

            <Cartao titulo="Transferências para humano" testId="arion-transferencias">
              <Grande>{p.transferencias_para_humano}</Grande>
              <Linha>conversas passadas para a equipe no período.</Linha>
            </Cartao>

            <Cartao
              titulo="Incidentes"
              testId="arion-incidentes"
              acao={{ rotulo: "Abrir o Assistente", onClick: () => abrirAssistente() }}
            >
              {correcoes?.erro ? (
                <SemDado />
              ) : (
                <>
                  <Grande cor={correcoes?.valor > 0 ? C.warn : undefined}>
                    {correcoes?.valor}
                  </Grande>
                  <Linha>correção(ões) aberta(s) esperando conserto.</Linha>
                </>
              )}
            </Cartao>

            <Cartao
              titulo="Tarefas que precisam de uma pessoa"
              testId="arion-tarefas"
              acao={{ rotulo: "Ver as tarefas", onClick: () => onIrPara?.("bot") }}
            >
              {humano?.erro ? (
                <SemDado />
              ) : (
                <>
                  <Grande cor={humano?.valor > 0 ? C.red : undefined}>{humano?.valor}</Grande>
                  <Linha>
                    {humano?.valor > 0
                      ? "esperando por você."
                      : "Nenhuma tarefa esperando por você."}
                  </Linha>
                </>
              )}
            </Cartao>

            <Cartao
              titulo="Custo do dia e acerto"
              testId="arion-custo-acerto"
              acao={{ rotulo: "Ver custo e acerto", onClick: () => onIrPara?.("bot") }}
            >
              {custo?.erro ? <SemDado /> : <Grande>{dolar(custo?.valor?.hoje)}</Grande>}
              <Linha>gasto com IA hoje</Linha>
              {acerto?.erro ? (
                <SemDado />
              ) : (
                <Linha>
                  Acerto nos últimos 7 dias:{" "}
                  {acerto?.valor?.acerto == null
                    ? "sem reservas lançadas"
                    : `${acerto.valor.acerto}%`}
                </Linha>
              )}
            </Cartao>
          </Stagger>

          <div className="mt-4" data-testid="arion-qualidade">
            <div className="text-[13px] font-semibold mb-2" style={{ color: C.ink }}>
              Qualidade do atendimento
            </div>
            {qual?.erro ? (
              <SemDado />
            ) : (
              <div className="rounded-lg p-3 text-xs" style={{ background: C.panel2 }}>
                <Linha>Pendências do revisor por dia (revisões do dia com dúvida):</Linha>
                {q.revisadas === 0 ? (
                  <SemDadoNoPeriodo />
                ) : (
                  <div
                    className="flex items-end gap-1 mt-2"
                    style={{ height: 56 }}
                    role="img"
                    aria-label="Pendências do revisor por dia"
                  >
                    {q.serie.map((d) => (
                      <div
                        key={d.dia}
                        className="flex-1 flex flex-col items-center justify-end h-full"
                      >
                        <div
                          title={`${d.rotulo}: ${textoDoPorcento(d.taxa)}`}
                          style={{
                            width: "100%",
                            height: `${d.altura}%`,
                            background: d.taxa == null ? "transparent" : C.warn,
                            borderRadius: 2,
                          }}
                        />
                      </div>
                    ))}
                  </div>
                )}
                <div className="flex gap-1 mt-1" style={{ color: C.inkFaint }}>
                  {q.serie.map((d) => (
                    <span key={d.dia} className="flex-1 text-center text-[10px]">
                      {d.rotulo.slice(0, 2)}
                    </span>
                  ))}
                </div>
                <div className="mt-2 space-y-0.5">
                  <Linha>
                    Revisor: {textoDoPorcento(q.pendencia)} pendência, {textoDoPorcento(q.correcao)}{" "}
                    correção ({q.revisadas} revisões)
                  </Linha>
                  <Linha>Correções registradas pela equipe: {q.correcoesRegistradas}</Linha>
                  <Linha>
                    Reservas do bot canceladas em 24 h:{" "}
                    {q.opsCriadas === 0
                      ? "sem reserva criada pelo bot no período"
                      : `${q.canceladas24h} de ${q.opsCriadas} (${textoDoPorcento(q.taxaCancelada24h)})`}
                  </Linha>
                  <Linha>
                    Divergências de verificação:{" "}
                    {q.opsCriadas === 0 ? "sem operação no período" : q.divergencias}
                  </Linha>
                  <Linha>
                    Custo por reserva criada:{" "}
                    {q.custoPorReserva == null ? "sem dado no período" : dolar(q.custoPorReserva)}
                  </Linha>
                  <Linha>
                    Tempo até a primeira saída (bot ou equipe):{" "}
                    {q.resposta ?? "sem resposta do bot no período"}
                  </Linha>
                  <Linha>Reserva mexida depois do Agendado: ainda não medido.</Linha>
                </div>
              </div>
            )}
          </div>

          <div className="mt-4" data-testid="arion-operacoes-problema">
            <div className="text-[13px] font-semibold mb-2" style={{ color: C.ink }}>
              Últimas operações com problema
            </div>
            {problemas?.erro ? (
              <SemDado />
            ) : problemas?.valor?.length === 0 ? (
              <div className="text-xs" style={{ color: C.inkFaint }}>
                Nenhuma operação falhou, ficou parcial ou foi interrompida.
              </div>
            ) : (
              <div className="space-y-2">
                {problemas?.valor?.map((o) => (
                  <div
                    key={o.id}
                    className="rounded-lg p-3 text-xs"
                    style={{ background: C.panel2 }}
                    data-testid="arion-operacao"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Pill color={o.estado === "parcialmente_concluida" ? C.warn : C.red}>
                        {ESTADO_DA_OPERACAO[o.estado] ?? o.estado}
                      </Pill>
                      <span style={{ color: C.ink }}>{ACAO[o.acao] ?? o.acao}</span>
                      <span style={{ color: C.inkFaint }}>{haQuantoTempo(o.criado_em)}</span>
                    </div>
                    {o.erro && (
                      <div className="mt-1" style={{ color: C.inkSoft, overflowWrap: "anywhere" }}>
                        {o.erro.length > 120 ? `${o.erro.slice(0, 120)}…` : o.erro}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <CartaoDesempenhoArion />

          <CartaoExcecaoDePreco />

          <CartaoBairrosSemMapeamento />

          <p className="text-[11px] mt-4" style={{ color: C.inkFaint }}>
            Não aparece neste painel: consumo de tokens e uso de ferramentas (custo com IA e custo
            por operação estão no cartão de desempenho). Integrações: só o horário da última
            mensagem recebida.
          </p>
        </FadeIn>
      )}
    </Card>
  );
}
