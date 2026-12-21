import { ListChecks } from "lucide-react";
import { useState } from "react";
import {
  FILTROS,
  contarTarefas,
  filtrarTarefas,
  resumoDaTarefa,
  rotuloDaPrioridade,
  rotuloDoEstado,
  rotuloDoTipo,
  textoDaProximaTentativa,
  textoDasTentativas,
  textoDoPrazo,
} from "../../domain/tarefasBot.js";
import { useTarefas } from "../../hooks/useTarefas.js";
import { mensagemAmigavel } from "../../lib/erros.js";
import { FolhaDeBaixo } from "../../ui/FolhaDeBaixo.jsx";
import { FadeIn, Presence, Skeleton, Spinner, Stagger, fadeScale } from "../../ui/motion/index.js";
import { C, Card, ErrorBanner, Field, Pill, TextArea } from "../tabShared.jsx";

// Fase 5 do Arion 2.0: as tarefas da máquina (database/162). Quando o bot esgota as tentativas ou
// a falha é grave, a tarefa fica "Precisa de uma pessoa": aqui o dono resolve ou cancela.

const SAIDA_MS = 200;

const COR_DO_ESTADO = {
  aguardando_humano: C.red,
  falhou: C.warn,
  concluida: C.green,
};

const ACOES = {
  concluida: {
    titulo: "Marcar como resolvida",
    texto: "Você já cuidou do problema e a tarefa pode ser encerrada.",
    botao: "Marcar como resolvida",
  },
  cancelada: {
    titulo: "Cancelar a tarefa",
    texto: "A tarefa deixa de valer e não será tentada de novo.",
    botao: "Cancelar a tarefa",
  },
};

function Tarefa({ tarefa, onAcao }) {
  const prazo = textoDoPrazo(tarefa);
  const proxima = textoDaProximaTentativa(tarefa);
  const resumo = resumoDaTarefa(tarefa);
  const humano = tarefa.estado === "aguardando_humano";
  const cor = COR_DO_ESTADO[tarefa.estado] ?? C.inkSoft;
  return (
    <div
      className="rounded-lg p-3 text-xs"
      style={{ background: C.panel2 }}
      data-testid="tarefa-do-arion"
    >
      <div className="flex flex-wrap items-center gap-1.5 mb-1">
        <Pill color={cor}>{rotuloDoEstado(tarefa.estado)}</Pill>
        <span className="font-semibold text-[13px]" style={{ color: C.ink }}>
          {rotuloDoTipo(tarefa.tipo)}
        </span>
      </div>
      <div style={{ color: C.inkSoft }}>
        Prioridade {rotuloDaPrioridade(tarefa.prioridade).toLowerCase()} · tentativa{" "}
        {textoDasTentativas(tarefa)}
        {prazo && ` · ${prazo}`}
      </div>
      {proxima && <div style={{ color: C.inkSoft }}>{proxima}</div>}
      {resumo && (
        <div className="mt-1" style={{ color: C.ink, overflowWrap: "anywhere" }}>
          {resumo}
        </div>
      )}
      {humano && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => onAcao(tarefa, "concluida")}
            className="btn-press toque-at text-xs px-3 py-1.5 rounded-md font-medium"
            style={{ background: C.amber, color: C.onBrand }}
          >
            Resolver
          </button>
          <button
            type="button"
            onClick={() => onAcao(tarefa, "cancelada")}
            className="btn-press toque-at text-xs px-3 py-1.5 rounded-md"
            style={{ background: C.panel, color: C.ink, border: `1px solid ${C.border}` }}
          >
            Cancelar
          </button>
        </div>
      )}
    </div>
  );
}

export default function SistemaBotTarefas() {
  const { tarefas, carregando, erro, recarregar, resolver } = useTarefas();
  const [filtro, setFiltro] = useState("humano");
  const [saindo, setSaindo] = useState(() => new Set());
  const [pedido, setPedido] = useState(null); // { tarefa, estado }
  const [aberta, setAberta] = useState(false);
  const [nota, setNota] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [erroSalvar, setErroSalvar] = useState("");

  const contagens = contarTarefas(tarefas);
  const visiveis = filtrarTarefas(tarefas, filtro).filter((t) => !saindo.has(t.id));
  const semPermissao = erro && (erro.cause?.code === "42501" || /42501/.test(erro.message ?? ""));

  const abrir = (tarefa, estado) => {
    setPedido({ tarefa, estado });
    setNota("");
    setErroSalvar("");
    setAberta(true);
  };
  const fechar = () => setAberta(false);

  const confirmar = async () => {
    setSalvando(true);
    setErroSalvar("");
    try {
      await resolver(pedido.tarefa.id, pedido.estado, nota.trim() || null);
      setSaindo((prev) => new Set(prev).add(pedido.tarefa.id));
      setAberta(false);
      setTimeout(recarregar, SAIDA_MS);
    } catch (e) {
      setErroSalvar(mensagemAmigavel(e, "Não foi possível salvar (só admin)."));
    } finally {
      setSalvando(false);
    }
  };

  const acao = pedido ? ACOES[pedido.estado] : null;

  return (
    <Card>
      <div className="text-sm font-semibold flex items-center gap-2 mb-1">
        <ListChecks size={16} style={{ color: C.inkSoft }} /> Tarefas do Arion
      </div>
      <p className="text-xs mb-3" style={{ color: C.inkSoft }}>
        Quando uma rotina do bot falha, ele tenta de novo sozinho. Se não der, a tarefa fica aqui
        esperando por você.
      </p>

      {contagens.humano > 0 && (
        <div
          className="rounded-lg px-3 py-2 mb-3 text-sm font-semibold"
          style={{ background: C.redSoft, color: C.red }}
          data-testid="tarefas-precisam-de-voce"
        >
          {contagens.humano === 1
            ? "1 tarefa precisa de você"
            : `${contagens.humano} tarefas precisam de você`}
        </div>
      )}

      {semPermissao ? (
        <div className="text-xs" style={{ color: C.inkFaint }}>
          Só o dono vê as tarefas do Arion.
        </div>
      ) : (
        <>
          {erro && (
            <ErrorBanner onRetry={recarregar} className="mb-3">
              {mensagemAmigavel(erro, "Não foi possível ler as tarefas do Arion.")}
            </ErrorBanner>
          )}

          <div className="flex flex-wrap gap-1.5 mb-3">
            {FILTROS.map((f) => {
              const ativo = f.id === filtro;
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFiltro(f.id)}
                  aria-pressed={ativo}
                  className="btn-press toque-at text-xs px-2.5 py-1.5 rounded-full"
                  style={
                    ativo
                      ? { background: C.amber, color: C.onBrand, fontWeight: 600 }
                      : { background: C.panel2, color: C.inkSoft }
                  }
                >
                  {f.rotulo} ({contagens[f.id]})
                </button>
              );
            })}
          </div>

          {carregando && tarefas.length === 0 && (
            <div aria-label="Carregando as tarefas do Arion" className="space-y-2">
              <Skeleton height={88} />
              <Skeleton height={88} />
            </div>
          )}

          {!carregando && !erro && visiveis.length === 0 && (
            <FadeIn>
              <div className="text-xs" style={{ color: C.inkFaint }}>
                {filtro === "humano"
                  ? "Nenhuma tarefa precisa de você."
                  : "Nenhuma tarefa nesta lista."}
              </div>
            </FadeIn>
          )}

          {visiveis.length > 0 && (
            <Stagger className="space-y-2">
              {visiveis.map((t) => (
                <Presence key={t.id} when={!saindo.has(t.id)} duration={SAIDA_MS} {...fadeScale}>
                  <Tarefa tarefa={t} onAcao={abrir} />
                </Presence>
              ))}
            </Stagger>
          )}
        </>
      )}

      <FolhaDeBaixo aberta={aberta} onFechar={fechar} titulo={acao?.titulo} testId="folha-tarefa">
        {pedido && acao && (
          <div className="px-2.5 pb-2">
            <p className="text-[13px] mb-2" style={{ color: "var(--at-ink-soft)" }}>
              {rotuloDoTipo(pedido.tarefa.tipo)}. {acao.texto}
            </p>
            <Field label="Nota (opcional)">
              <TextArea
                rows={2}
                value={nota}
                onChange={(e) => setNota(e.target.value)}
                data-foco-inicial
              />
            </Field>
            {erroSalvar && (
              <ErrorBanner onDismiss={() => setErroSalvar("")} className="mt-2">
                {erroSalvar}
              </ErrorBanner>
            )}
            <div className="flex flex-wrap gap-2 mt-3">
              <button
                type="button"
                onClick={confirmar}
                disabled={salvando}
                className="btn-press toque-at flex items-center gap-1.5 text-xs px-3 py-2 rounded-md font-medium disabled:opacity-40"
                style={{ background: C.amber, color: C.onBrand }}
              >
                {salvando && <Spinner size={12} />}
                {acao.botao}
              </button>
              <button
                type="button"
                onClick={fechar}
                disabled={salvando}
                className="btn-press toque-at text-xs px-3 py-2 rounded-md"
                style={{ background: C.panel2, color: C.ink, border: `1px solid ${C.border}` }}
              >
                Voltar
              </button>
            </div>
          </div>
        )}
      </FolhaDeBaixo>
    </Card>
  );
}
