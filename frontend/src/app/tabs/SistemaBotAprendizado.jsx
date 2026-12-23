import {
  Check,
  Clock,
  Eye,
  FlaskConical,
  Pencil,
  RotateCcw,
  Save,
  Sparkles,
  X,
} from "lucide-react";
import { useState } from "react";
import { useHasRole } from "../../auth/AuthProvider.jsx";
import {
  FILTROS_DE_LICAO,
  TIPOS_DE_LICAO,
  TIPOS_QUE_EXIGEM_APROVACAO,
  contagensPorFiltro,
  filtrarLicoes,
  haQuantoTempo,
  mensagemDoAprendizado,
  mensagemDoTesteGeral,
  rotuloDaOrigem,
  rotuloDoEstado,
} from "../../domain/botAprendizado.js";
import {
  FILTROS_DE_CATEGORIA,
  conflitoDaLicao,
  explicacaoDoRisco,
  explicarErroDaLicao,
  filtrarPorCategoria,
  lerRelatorioColado,
  podeAprovar,
  resumoDoReplay,
  resumoDoTeste,
  riscoDaLicao,
  rotuloDaCategoria,
  rotuloDoRisco,
} from "../../domain/conhecimento.js";
import { useBotLearnings } from "../../hooks/useBotLearnings.js";
import { mensagemAmigavel } from "../../lib/erros.js";
import { FadeIn, Skeleton } from "../../ui/motion/index.js";
import { C, Card, ErrorBanner, Field, Pill, TextArea, TextInput } from "../tabShared.jsx";
import HistoricoDaLicao from "./SistemaBotLicaoHistorico.jsx";

const botao = (cor) => ({
  background: cor ? `${cor}22` : C.panel2,
  color: cor ?? C.inkSoft,
  border: `1px solid ${cor ? `${cor}66` : C.border}`,
  minHeight: 44,
});

function ColarReplay({ licao, onRegistrar }) {
  const [aberto, setAberto] = useState(false);
  const [texto, setTexto] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState("");
  const [resultado, setResultado] = useState(null);

  const enviar = async () => {
    setErro("");
    const lido = lerRelatorioColado(texto);
    if (!lido.ok) return setErro(lido.mensagem);
    setEnviando(true);
    try {
      const r = await onRegistrar(licao, lido.relatorio);
      if (!r.ok) return setErro(r.mensagem || "Não foi possível gravar o replay.");
      setResultado(r);
      setTexto("");
      setAberto(false);
    } catch (e) {
      setErro(explicarErroDaLicao(e) ?? mensagemAmigavel(e, "Não foi possível gravar o replay."));
    } finally {
      setEnviando(false);
    }
  };

  return (
    <div className="mt-2">
      {resultado && (
        <FadeIn>
          <output
            className="block text-[11px] mb-1"
            style={{ color: resultado.liberado ? C.green : C.warn, overflowWrap: "anywhere" }}
          >
            {resultado.mensagem}
            {resultado.motivo && <span style={{ color: C.inkSoft }}> · {resultado.motivo}</span>}
          </output>
        </FadeIn>
      )}
      {!aberto ? (
        <button
          type="button"
          onClick={() => setAberto(true)}
          aria-label={`Colar relatório do replay de ${licao.title}`}
          className="btn-press flex items-center gap-1 text-[11px] px-2 py-1 rounded-md"
          style={botao()}
        >
          <FlaskConical size={12} /> Colar relatório do replay
        </button>
      ) : (
        <FadeIn>
          <Field label="Relatório do replay (arquivo licao-<id>.json do simulador)">
            <TextArea
              rows={6}
              value={texto}
              disabled={enviando}
              onChange={(e) => setTexto(e.target.value)}
              placeholder='{"veredito":"aprovado", ...}'
              style={{ minHeight: 44, fontFamily: "monospace", fontSize: 12 }}
            />
          </Field>
          {enviando && <Skeleton height={44} />}
          {erro && (
            <div className="mt-1.5">
              <ErrorBanner>{erro}</ErrorBanner>
            </div>
          )}
          <div className="flex items-center gap-2 mt-2">
            <button
              type="button"
              onClick={enviar}
              disabled={enviando}
              aria-label={`Enviar relatório do replay de ${licao.title}`}
              className="btn-press flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-md font-medium disabled:opacity-40"
              style={{ background: C.amber, color: C.onBrand, minHeight: 44 }}
            >
              <Save size={13} /> {enviando ? "Enviando…" : "Enviar relatório"}
            </button>
            <button
              type="button"
              onClick={() => {
                setAberto(false);
                setErro("");
              }}
              disabled={enviando}
              className="btn-press text-xs px-3 py-1.5 rounded-md"
              style={botao()}
            >
              Cancelar
            </button>
          </div>
        </FadeIn>
      )}
    </div>
  );
}

function Licao({ licao, onRevisar, onEditar, onHistorico, onReverter, onReplay, desativada }) {
  const [editando, setEditando] = useState(false);
  const [form, setForm] = useState({ title: licao.title, content: licao.content });
  const [salvando, setSalvando] = useState(false);
  const tipo = TIPOS_DE_LICAO[licao.kind];
  const exigeAprovacao = TIPOS_QUE_EXIGEM_APROVACAO.includes(licao.kind);
  const proposta = licao.status === "proposta";
  const admin = useHasRole("admin");
  const teste = resumoDoTeste(licao);
  const replay = resumoDoReplay(licao);
  const risco = riscoDaLicao(licao) ?? licao.risco;
  const conflito = conflitoDaLicao(licao);
  const aprovar = podeAprovar(licao, { admin });
  const corDo = (ok) => (ok === false ? C.red : ok ? C.green : C.inkFaint);

  const salvar = async () => {
    if (form.title.trim().length < 3 || form.content.trim().length < 10) return;
    setSalvando(true);
    try {
      await onEditar(licao, { title: form.title.trim(), content: form.content.trim() });
      setEditando(false);
    } finally {
      setSalvando(false);
    }
  };

  if (editando) {
    return (
      <div className="rounded-lg p-3" style={{ background: C.panel2 }}>
        <Field label="Título">
          <TextInput
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
          />
        </Field>
        <Field label="O que o bot aprendeu">
          <TextArea
            rows={3}
            value={form.content}
            onChange={(e) => setForm({ ...form, content: e.target.value })}
          />
        </Field>
        <div className="flex items-center gap-2 mt-2">
          <button
            type="button"
            onClick={salvar}
            disabled={salvando}
            className="btn-press flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-md font-medium disabled:opacity-40"
            style={{ background: C.amber, color: C.onBrand }}
          >
            <Save size={13} /> {salvando ? "Salvando…" : "Salvar"}
          </button>
          <button
            type="button"
            onClick={() => setEditando(false)}
            className="btn-press text-xs px-3 py-1.5 rounded-md"
            style={botao()}
          >
            Cancelar
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="rounded-lg px-3 py-2.5"
      style={{ background: C.panel2, opacity: desativada ? 0.6 : 1 }}
    >
      <div className="flex flex-wrap items-center gap-1.5 mb-1">
        <Pill color={exigeAprovacao ? C.warn : C.blue}>{tipo?.rotulo ?? licao.kind}</Pill>
        <Pill color={C.inkSoft}>{rotuloDaCategoria(licao.kind)}</Pill>
        {licao.evidence_count > 1 && (
          <span className="text-[11px]" style={{ color: C.inkFaint }}>
            visto {licao.evidence_count}×
          </span>
        )}
        <span className="text-[11px]" style={{ color: C.inkFaint }}>
          · {haQuantoTempo(licao.last_seen_at)}
        </span>
      </div>
      <div className="text-[13px] font-semibold" style={{ color: C.ink }}>
        {licao.title}
      </div>
      <div className="text-[12px] mt-0.5" style={{ color: C.inkSoft, overflowWrap: "anywhere" }}>
        {licao.content}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
        <Pill color={C.brandText}>{rotuloDoEstado(licao)}</Pill>
        <span className="text-[11px]" style={{ color: C.inkFaint }}>
          {rotuloDaOrigem(licao.origem)} · {rotuloDoRisco(risco)}
        </span>
        {licao.reviewed_at && (
          <span className="text-[11px]" style={{ color: C.inkFaint }}>
            · revisada {haQuantoTempo(licao.reviewed_at)}
          </span>
        )}
      </div>
      {explicacaoDoRisco(risco) && (
        <div
          className="text-[11px] mt-1"
          style={{ color: risco === "critico" ? C.warn : C.inkFaint }}
        >
          {explicacaoDoRisco(risco)}
        </div>
      )}
      <div className="text-[11px] mt-1" style={{ color: corDo(teste.ok) }}>
        {teste.texto}
        {teste.estado === "exige_dono" && (
          <span style={{ color: C.inkSoft }}>
            {" "}
            (mexe em política, como desconto ou cancelamento: só o dono decide)
          </span>
        )}
        {teste.motivos.length > 0 && (
          <ul className="list-disc pl-4 mt-0.5" style={{ color: C.inkSoft }}>
            {teste.motivos.map((m) => (
              <li key={m} style={{ overflowWrap: "anywhere" }}>
                {m}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="text-[11px] mt-1" style={{ color: corDo(replay.ok) }}>
        {replay.texto}
        {replay.codigo && (
          <span style={{ color: C.inkFaint }}> · relatório {replay.codigo.slice(0, 8)}</span>
        )}
        {replay.motivo && <span style={{ color: C.inkSoft }}> · {replay.motivo}</span>}
      </div>
      {admin && risco === "critico" && !desativada && (
        <ColarReplay licao={licao} onRegistrar={onReplay} />
      )}
      {conflito && !desativada && (
        <FadeIn>
          <div
            className="rounded-md px-2.5 py-2 mt-2 text-[12px]"
            style={{ background: C.amberSoft, color: C.ink, overflowWrap: "anywhere" }}
          >
            <div className="font-semibold mb-1">Conflito: há uma sugestão de atualização</div>
            <div className="text-[11px]" style={{ color: C.inkSoft }}>
              Texto atual
            </div>
            <div className="mb-1.5">{conflito.atual}</div>
            <div className="text-[11px]" style={{ color: C.inkSoft }}>
              Texto sugerido
            </div>
            <div>{conflito.sugerido}</div>
            <div className="text-[11px] mt-1.5" style={{ color: C.inkSoft }}>
              Aceitar não troca o texto na hora: a lição volta para proposta e precisa de teste,
              replay e da sua aprovação.
            </div>
            {admin && (
              <div className="flex flex-wrap items-center gap-1.5 mt-2">
                <button
                  type="button"
                  onClick={() => onRevisar(licao, "aceitar_sugestao")}
                  aria-label={`Aceitar a sugestão para ${licao.title}`}
                  className="btn-press toque-at flex items-center gap-1 text-[11px] font-semibold px-2 py-1 rounded-md"
                  style={botao(C.green)}
                >
                  <Check size={12} /> Aceitar a sugestão
                </button>
                <button
                  type="button"
                  onClick={() => onRevisar(licao, "manter")}
                  aria-label={`Manter ${licao.title} como está`}
                  className="btn-press toque-at text-[11px] px-2 py-1 rounded-md"
                  style={botao()}
                >
                  Manter como está
                </button>
              </div>
            )}
          </div>
        </FadeIn>
      )}
      {!admin && (
        <div className="text-[11px] mt-2" style={{ color: C.inkFaint }}>
          Só o dono aprova, edita ou recusa lições.
        </div>
      )}
      {admin && (
        <div className="flex flex-wrap items-center gap-1.5 mt-2">
          {desativada ? (
            <button
              type="button"
              onClick={() => onRevisar(licao, "restaurar")}
              aria-label={`Restaurar ${licao.title}`}
              className="btn-press flex items-center gap-1 text-[11px] px-2 py-1 rounded-md"
              style={botao()}
            >
              <RotateCcw size={12} /> Restaurar para revisão
            </button>
          ) : (
            <>
              {proposta ? (
                <button
                  type="button"
                  onClick={() => onRevisar(licao, "aprovar")}
                  disabled={!aprovar.pode}
                  aria-label={`Aprovar ${licao.title}`}
                  aria-describedby={aprovar.pode ? undefined : `falta-${licao.id}`}
                  className="btn-press toque-at flex items-center gap-1 text-[11px] font-semibold px-2 py-1 rounded-md disabled:opacity-40"
                  style={botao(C.green)}
                >
                  <Check size={12} /> Aprovar
                </button>
              ) : licao.needs_review ? (
                <button
                  type="button"
                  onClick={() => onRevisar(licao, "confirmar")}
                  aria-label={`Está certo: ${licao.title}`}
                  className="btn-press flex items-center gap-1 text-[11px] font-semibold px-2 py-1 rounded-md"
                  style={botao(C.green)}
                >
                  <Check size={12} /> Está certo
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => setEditando(true)}
                aria-label={`Editar ${licao.title}`}
                className="btn-press flex items-center gap-1 text-[11px] px-2 py-1 rounded-md"
                style={botao()}
              >
                <Pencil size={12} /> Editar
              </button>
              {licao.status === "ativa" && (
                <button
                  type="button"
                  onClick={() => onRevisar(licao, "desatualizar")}
                  aria-label={`Marcar ${licao.title} como desatualizada`}
                  className="btn-press toque-at flex items-center gap-1 text-[11px] px-2 py-1 rounded-md"
                  style={botao()}
                >
                  <Clock size={12} /> Marcar desatualizada
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  onRevisar(licao, proposta || licao.needs_review ? "recusar" : "arquivar")
                }
                aria-label={`${proposta || licao.needs_review ? "Recusar" : "Desativar"} ${licao.title}`}
                className="btn-press flex items-center gap-1 text-[11px] px-2 py-1 rounded-md"
                style={botao(C.red)}
              >
                <X size={12} /> {proposta || licao.needs_review ? "Recusar" : "Desativar"}
              </button>
            </>
          )}
        </div>
      )}
      {admin && proposta && !aprovar.pode && aprovar.motivo && (
        <div id={`falta-${licao.id}`} className="text-[11px] mt-1" style={{ color: C.warn }}>
          {aprovar.motivo}
        </div>
      )}
      <HistoricoDaLicao licao={licao} carregar={onHistorico} onReverter={onReverter} />
    </div>
  );
}

function NotaDoCliente({ nota, onEditar }) {
  const [editando, setEditando] = useState(false);
  const [texto, setTexto] = useState(nota.notes);
  const [salvando, setSalvando] = useState(false);
  const desativada = nota.status !== "ativa";

  const salvar = async () => {
    if (texto.trim().length < 10) return;
    setSalvando(true);
    try {
      await onEditar(nota, { notes: texto.trim() });
      setEditando(false);
    } finally {
      setSalvando(false);
    }
  };

  return (
    <div
      className="rounded-lg px-3 py-2.5"
      style={{ background: C.panel2, opacity: desativada ? 0.6 : 1 }}
    >
      <div className="flex flex-wrap items-center gap-1.5 mb-1">
        <span className="text-[13px] font-semibold" style={{ color: C.ink }}>
          {nota.customer_name}
        </span>
        {nota.evidence_count > 1 && (
          <span className="text-[11px]" style={{ color: C.inkFaint }}>
            atualizado {nota.evidence_count}×
          </span>
        )}
        <span className="text-[11px]" style={{ color: C.inkFaint }}>
          · {haQuantoTempo(nota.last_seen_at)}
        </span>
        {desativada && <Pill color={C.inkFaint}>desativada</Pill>}
      </div>
      {editando ? (
        <>
          <Field label={`Anotação sobre ${nota.customer_name}`}>
            <TextArea rows={3} value={texto} onChange={(e) => setTexto(e.target.value)} />
          </Field>
          <div className="flex items-center gap-2 mt-2">
            <button
              type="button"
              onClick={salvar}
              disabled={salvando}
              className="btn-press flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-md font-medium disabled:opacity-40"
              style={{ background: C.amber, color: C.onBrand }}
            >
              <Save size={13} /> {salvando ? "Salvando…" : "Salvar"}
            </button>
            <button
              type="button"
              onClick={() => setEditando(false)}
              className="btn-press text-xs px-3 py-1.5 rounded-md"
              style={botao()}
            >
              Cancelar
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="text-[12px]" style={{ color: C.inkSoft, overflowWrap: "anywhere" }}>
            {nota.notes}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 mt-2">
            <button
              type="button"
              onClick={() => setEditando(true)}
              aria-label={`Editar anotação de ${nota.customer_name}`}
              className="btn-press flex items-center gap-1 text-[11px] px-2 py-1 rounded-md"
              style={botao()}
            >
              <Pencil size={12} /> Editar
            </button>
            <button
              type="button"
              onClick={() => onEditar(nota, { status: desativada ? "ativa" : "arquivada" })}
              aria-label={`${desativada ? "Reativar" : "Desativar"} anotação de ${nota.customer_name}`}
              className="btn-press flex items-center gap-1 text-[11px] px-2 py-1 rounded-md"
              style={desativada ? botao() : botao(C.red)}
            >
              {desativada ? (
                <>
                  <RotateCcw size={12} /> Reativar
                </>
              ) : (
                <>
                  <X size={12} /> Desativar
                </>
              )}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * Sistema → Bot → Aprendizado do bot (issue #218). O bot observa as conversas em
 * qualquer modo (clientes, atendente, o que ele mesmo enviou e o rascunho do modo
 * sombra), propõe lições e anota o que vale lembrar de cada cliente recorrente.
 * Linguagem, estilo, fluxo e respostas por situação já valem e pedem conferência;
 * informações (fatos e funcionamento da empresa) só valem depois de aprovadas.
 */
export default function SistemaBotAprendizado() {
  const ap = useBotLearnings();
  const [erro, setErro] = useState("");
  const [aviso, setAviso] = useState("");
  const [verDescartadas, setVerDescartadas] = useState(false);
  const [verClientes, setVerClientes] = useState(false);
  const [filtro, setFiltro] = useState("todas");
  const [avisoTeste, setAvisoTeste] = useState("");
  const [categoria, setCategoria] = useState("todas");

  const tentar = async (fn, msg) => {
    setErro("");
    try {
      return await fn();
    } catch (e) {
      setErro(explicarErroDaLicao(e) ?? mensagemAmigavel(e, msg));
      throw e;
    }
  };
  const revisar = (licao, acao) =>
    tentar(() => ap.revisar(licao, acao), "Não foi possível salvar (só admin).").catch(() => {});
  const editar = (licao, campos) =>
    tentar(() => ap.editar(licao, campos), "Não foi possível salvar (só admin).");
  const editarNota = (nota, campos) =>
    tentar(() => ap.editarNota(nota, campos), "Não foi possível salvar (só admin).");
  const aprender = async () => {
    setAviso("");
    try {
      const r = await tentar(() => ap.aprenderAgora(), "Não foi possível aprender agora.");
      setAviso(mensagemDoAprendizado(r));
    } catch {
      /* o erro já está na tela */
    }
  };

  const testar = async () => {
    setAvisoTeste("");
    try {
      const r = await tentar(() => ap.testarTodas(), "Não foi possível testar as lições.");
      setAvisoTeste(mensagemDoTesteGeral(r));
    } catch {
      /* o erro já está na tela */
    }
  };
  const reverter = (licao, transicao) => ap.reverter(licao, transicao);
  const registrarReplay = (licao, relatorio) => ap.registrarReplay(licao, relatorio);

  const n = ap.numeros;
  const contagens = contagensPorFiltro(ap.todas);
  const doFiltro = (lista) => filtrarPorCategoria(filtrarLicoes(lista, filtro), categoria);
  const revisarLista = doFiltro(ap.paraRevisar);
  const emUsoLista = doFiltro(ap.emUso);
  const descartadasLista = doFiltro(ap.descartadas);
  const props = {
    onRevisar: revisar,
    onEditar: editar,
    onHistorico: ap.historico,
    onReverter: reverter,
    onReplay: registrarReplay,
  };

  return (
    <Card>
      <div className="text-sm font-semibold mb-1 flex items-center gap-2">
        <Eye size={16} style={{ color: C.inkSoft }} /> Aprendizado do bot
      </div>
      <p className="text-xs mb-3" style={{ color: C.inkSoft }}>
        Isto é o treino do bot para o modo automático: tudo o que ele aprende aqui é o que ele vai
        usar quando atender sozinho. Por isso ele aprende o tempo todo, em qualquer modo (IA, manual
        ou sombra), e nunca para: lê o que os clientes escrevem, como o atendente responde e agenda,
        o que cada situação pede e quem são os clientes recorrentes. Quando as conversas mostram
        algo diferente do que você já aprovou, ele sugere a atualização (você decide), e lições que
        não aparecem há 4 meses voltam para conferência. Disso saem lições, sem nomes nem telefones.
        O jeito dos clientes falarem, o estilo do atendente, as respostas por situação e como a
        viagem funciona (paradas, plataforma, chegada) já passam a valer (confira abaixo);
        informações como preço, regra e o funcionamento da empresa só valem depois que você aprovar.
        O texto das conversas é apagado após 90 dias.
      </p>

      {erro && (
        <ErrorBanner onDismiss={() => setErro("")} className="mb-3">
          {erro}
        </ErrorBanner>
      )}
      {ap.error && (
        <ErrorBanner onRetry={ap.recarregar} className="mb-3">
          {mensagemAmigavel(ap.error, "Não foi possível carregar o aprendizado.")}
        </ErrorBanner>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-3">
        <div className="text-xs" style={{ color: C.inkSoft }}>
          <b style={{ color: C.ink }}>{n?.observacoes ?? 0}</b> mensagens observadas ·{" "}
          <b style={{ color: C.ink }}>{n?.pendentes ?? 0}</b> esperando para aprender · último
          aprendizado {haQuantoTempo(n?.ultimo_aprendizado)}
        </div>
        <button
          type="button"
          onClick={aprender}
          disabled={ap.aprendendo}
          className="btn-press flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-md font-medium disabled:opacity-40"
          style={{ background: C.amber, color: C.onBrand }}
        >
          <Sparkles size={13} /> {ap.aprendendo ? "Aprendendo…" : "Aprender agora"}
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2 mb-2">
        <button
          type="button"
          onClick={testar}
          disabled={ap.testando}
          className="btn-press toque-at flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-md font-medium disabled:opacity-40"
          style={botao()}
        >
          <FlaskConical size={13} />{" "}
          {ap.testando ? "Testando…" : "Testar todas (teste gratuito, offline, sem IA)"}
        </button>
      </div>
      {avisoTeste && (
        <FadeIn>
          <div
            className="text-xs rounded-lg px-3 py-2 mb-3"
            style={{ background: C.greenSoft, color: C.green }}
          >
            {avisoTeste}
          </div>
        </FadeIn>
      )}
      <div
        className="flex flex-wrap items-center gap-1.5 mb-3"
        role="group"
        aria-label="Filtrar lições"
      >
        {FILTROS_DE_LICAO.map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => setFiltro(f.id)}
            aria-pressed={filtro === f.id}
            className="btn-press toque-at text-[11px] px-2 py-1 rounded-md"
            style={filtro === f.id ? botao(C.amber) : botao()}
          >
            {f.rotulo} ({contagens[f.id]})
          </button>
        ))}
      </div>
      <div
        className="flex flex-wrap items-center gap-1.5 mb-3"
        role="group"
        aria-label="Filtrar por categoria"
      >
        {FILTROS_DE_CATEGORIA.map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => setCategoria(f.id)}
            aria-pressed={categoria === f.id}
            className="btn-press toque-at text-[11px] px-2 py-1 rounded-md"
            style={categoria === f.id ? botao(C.amber) : botao()}
          >
            {f.rotulo}
          </button>
        ))}
      </div>
      {aviso && (
        <div
          className="text-xs rounded-lg px-3 py-2 mb-3"
          style={{ background: C.greenSoft, color: C.green }}
        >
          {aviso}
        </div>
      )}

      {ap.loading && ap.todas.length === 0 && (
        <div className="space-y-2 mb-3" aria-busy="true">
          <Skeleton height={92} />
          <Skeleton height={92} />
        </div>
      )}
      <div className="text-xs font-semibold mb-2" style={{ color: C.ink }}>
        Para você revisar ({revisarLista.length})
      </div>
      {revisarLista.length === 0 ? (
        <div className="text-xs mb-3" style={{ color: C.inkFaint }}>
          Nada esperando revisão.
        </div>
      ) : (
        <div className="space-y-2 mb-3">
          {revisarLista.map((l) => (
            <Licao key={l.id} licao={l} {...props} />
          ))}
        </div>
      )}

      <div className="text-xs font-semibold mb-2" style={{ color: C.ink }}>
        Valendo no bot ({emUsoLista.length})
      </div>
      {emUsoLista.length === 0 ? (
        <div className="text-xs mb-3" style={{ color: C.inkFaint }}>
          Ainda não há lições revisadas em uso.
        </div>
      ) : (
        <div className="space-y-2 mb-3">
          {emUsoLista.map((l) => (
            <Licao key={l.id} licao={l} {...props} />
          ))}
        </div>
      )}

      <div className="mb-3">
        <button
          type="button"
          onClick={() => setVerClientes((v) => !v)}
          className="btn-press text-xs font-semibold underline"
          style={{ color: C.ink }}
        >
          {verClientes ? "Ocultar" : "Ver"} clientes recorrentes ({ap.notasDeClientes.length})
        </button>
        {verClientes && (
          <div className="space-y-2 mt-2">
            {ap.notasDeClientes.length === 0 ? (
              <div className="text-xs" style={{ color: C.inkFaint }}>
                Nenhum cliente anotado ainda. As anotações aparecem quando um cliente com 2 ou mais
                viagens conversa com a empresa.
              </div>
            ) : (
              ap.notasDeClientes.map((n) => (
                <NotaDoCliente key={n.id} nota={n} onEditar={editarNota} />
              ))
            )}
          </div>
        )}
      </div>

      {ap.descartadas.length > 0 && (
        <div>
          <button
            type="button"
            onClick={() => setVerDescartadas((v) => !v)}
            className="btn-press text-xs underline"
            style={{ color: C.inkSoft }}
          >
            {verDescartadas ? "Ocultar" : "Ver"} recusadas e desativadas ({ap.descartadas.length})
          </button>
          {verDescartadas && (
            <div className="space-y-2 mt-2">
              {descartadasLista.map((l) => (
                <Licao key={l.id} licao={l} {...props} desativada />
              ))}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
