// Tela de Pedido (celular primeiro): tudo o que se sabe do pedido — conversa, o que o bot entendeu
// com a prova de cada campo, auditor, pendências — e a reserva editável, com a sugestão da IA.
import { ArrowLeft, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { correcaoDoPedido, formDoPedido, mudancasDoPedido } from "../../domain/pedido.js";
import { usePedido } from "../../hooks/usePedido.js";
import { mensagemAmigavel } from "../../lib/erros.js";
import { FadeIn, ProgressBar, Skeleton } from "../../ui/motion/index.js";
import { CartaoDeAcao } from "../assistente/Cartoes.jsx";
import {
  C,
  Card,
  ErrorBanner,
  Field,
  Select,
  TextArea,
  TextInput,
  anotacaoBase,
  fmtDataHora,
  fmtDate,
  useDropoff,
} from "../tabShared.jsx";

const CAMPO_DO_BOT = {
  trip_date: "Data",
  direction: "Sentido",
  quantity: "Quantidade",
  route_point_code: "Ponto",
  pickup_neighborhood: "Bairro",
  pickup_detail: "Endereço",
  dropoff_location: "Desembarque",
  type: "Tipo",
};
const QUEM = { cliente: "Cliente", equipe: "Equipe", bot: "Bot", bot_rascunho: "Bot (rascunho)" };
const botao = "btn-press rounded-xl min-h-[48px] px-4 text-[15px] font-semibold";

function Secao({ titulo, children }) {
  return (
    <FadeIn>
      <h2 className="text-[13px] font-semibold mb-1.5" style={{ color: C.inkSoft }}>
        {titulo}
      </h2>
      <Card style={{ overflowWrap: "anywhere" }}>{children}</Card>
    </FadeIn>
  );
}

function Nota({ children, cor = C.inkFaint }) {
  return (
    <span className="block text-[12px]" style={{ color: cor }}>
      {children}
    </span>
  );
}

function FormDaReserva({ reserva, trips, peloBot, onSalvar, onCancelar }) {
  const [inicial] = useState(() => formDoPedido(reserva, anotacaoBase(reserva)));
  const [f, setF] = useState(inicial);
  const [guardarErro, setGuardarErro] = useState(peloBot);
  const [salvando, setSalvando] = useState(false);
  const [aviso, setAviso] = useState("");
  const dropoff = useDropoff();
  const pontos = trips[f.direcao]?.pontos ?? [];
  const passagem = reserva.tipo === "passagem";
  const campo = (rotulo, k, props = {}) => (
    <Field label={rotulo}>
      <TextInput value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} {...props} />
    </Field>
  );

  const executar = async (fazer) => {
    setSalvando(true);
    setAviso("");
    try {
      setAviso((await fazer()) || "Salvo.");
    } catch (e) {
      setAviso(mensagemAmigavel(e, "Não foi possível salvar."));
    } finally {
      setSalvando(false);
    }
  };
  const salvar = () => {
    const m = mudancasDoPedido(reserva, f, inicial);
    if (m.erro) {
      setAviso(m.erro);
      return;
    }
    executar(() => onSalvar(m, guardarErro));
  };
  const cancelar = () => {
    const pergunta = `Cancelar a reserva de ${reserva.nome || "sem nome"}? Ela fica no histórico.`;
    if (window.confirm(pergunta)) executar(onCancelar);
  };

  return (
    <>
      <div className="grid grid-cols-2 gap-x-2">
        {campo("Data", "data", { type: "date" })}
        <Field label="Sentido">
          <Select
            value={f.direcao}
            onChange={(e) =>
              setF({
                ...f,
                direcao: e.target.value,
                pontoId: trips[e.target.value]?.pontos[0]?.id ?? "",
                desembarqueArea: "",
              })
            }
          >
            <option value="ida">Ida</option>
            <option value="volta">Volta</option>
          </Select>
        </Field>
      </div>
      <Field label="Ponto">
        <Select value={f.pontoId} onChange={(e) => setF({ ...f, pontoId: e.target.value })}>
          <option value="">—</option>
          {pontos.map((p) => (
            <option key={p.id} value={p.id}>
              {p.nome}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Endereço">
        <TextArea
          rows={2}
          value={f.endereco}
          onChange={(e) => setF({ ...f, endereco: e.target.value })}
        />
      </Field>
      {campo("Bairro", "bairro")}
      <Field label="Cidade do desembarque">
        <Select
          value={f.desembarqueArea}
          onChange={(e) => setF({ ...f, desembarqueArea: e.target.value })}
        >
          <option value="">—</option>
          {dropoff.porDirecao(f.direcao).map((a) => (
            <option key={a.code} value={a.code}>
              {a.label}
            </option>
          ))}
        </Select>
      </Field>
      {campo("Desembarque", "desembarque")}
      {passagem && (
        <div className="grid grid-cols-2 gap-x-2">
          {campo("Quantidade", "quantidade", { type: "number", min: 1 })}
          {campo("Preço por passagem", "valor", { inputMode: "decimal" })}
        </div>
      )}
      {campo("Nome", "nome")}
      {campo("Telefone", "telefone", { inputMode: "tel" })}
      <label className="flex items-center gap-2 min-h-[44px] text-[13px]" style={{ color: C.ink }}>
        <input
          type="checkbox"
          checked={guardarErro}
          onChange={(e) => setGuardarErro(e.target.checked)}
        />
        O bot errou: guardar a correção para ele aprender
      </label>
      {salvando && <ProgressBar />}
      {aviso && (
        <p role="status" className="text-[13px] py-1" style={{ color: C.ink }}>
          {aviso}
        </p>
      )}
      <div className="flex gap-2 mt-1">
        <button
          type="button"
          disabled={salvando}
          onClick={salvar}
          className={`${botao} flex-1`}
          style={{ background: C.brand, color: C.onBrand }}
        >
          Salvar
        </button>
        <button
          type="button"
          disabled={salvando}
          onClick={cancelar}
          className={botao}
          style={{ background: C.panel2, color: C.red }}
        >
          Cancelar reserva
        </button>
      </div>
    </>
  );
}

function OQueOBotEntendeu({ contexto, trips }) {
  const itens = contexto.pedidos[0]?.itens ?? [];
  const nomeDoPonto = (dir, id) => trips[dir]?.pontos.find((x) => x.id === id)?.nome ?? id;
  return (
    <Secao titulo="O que o bot entendeu">
      {itens.map((item) => (
        <dl key={JSON.stringify(item)} className="text-[13px] space-y-1.5 mb-2">
          <dt className="font-semibold" style={{ color: C.ink }}>
            {item.acao}
          </dt>
          {Object.entries(item.campos ?? {})
            .filter(([, v]) => v != null && v !== "")
            .map(([k, v]) => (
              <dd key={k} style={{ color: C.ink }}>
                {CAMPO_DO_BOT[k] ?? k}: {String(v)}
                <Nota>{item.prova?.[k] ? `prova: “${item.prova[k]}”` : "sem prova"}</Nota>
              </dd>
            ))}
        </dl>
      ))}
      {contexto.rascunhos.map((d) => (
        <p key={d.id} className="text-[13px] mb-2" style={{ color: C.ink }}>
          {[
            `Reserva pronta (${d.status}): ${d.trip_date ? fmtDate(d.trip_date) : "sem data"}`,
            d.direction,
            nomeDoPonto(d.direction, d.route_point_code),
            d.quantity && `${d.quantity} passagem(ns)`,
            d.pickup_detail,
          ]
            .filter(Boolean)
            .join(" · ")}
          <Nota>
            {[d.client_excerpt && `prova: “${d.client_excerpt}”`, d.notes]
              .filter(Boolean)
              .join(" · ")}
          </Nota>
        </p>
      ))}
      {contexto.operacoes.map((o) => (
        <Nota key={o.id} cor={C.inkSoft}>
          {fmtDataHora(o.criado_em)} · {o.acao}: {o.estado}
          {o.erro ? ` · ${o.erro}` : ""}
        </Nota>
      ))}
      {!itens.length && !contexto.rascunhos.length && !contexto.operacoes.length && (
        <Nota>O bot não registrou leitura deste pedido.</Nota>
      )}
    </Secao>
  );
}

export default function PedidoScreen({ alvo, trips, visivel, onFechar }) {
  const p = usePedido(alvo);
  const [escolhida, setEscolhida] = useState(null);
  const c = p.contexto;
  const reservas = c?.reservas ?? [];
  const reserva = reservas.find((r) => r.id === (escolhida ?? c?.reserva_id)) ?? reservas[0];
  const ativa = !!reserva && reserva.status !== "cancelada";
  const peloBot = !!(c?.pedidos.length || c?.rascunhos.length);

  useEffect(() => {
    const tecla = (e) => e.key === "Escape" && onFechar();
    document.addEventListener("keydown", tecla);
    return () => document.removeEventListener("keydown", tecla);
  }, [onFechar]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Pedido"
      data-testid="tela-pedido"
      className="fixed inset-0 z-40 overflow-y-auto"
      style={{
        background: C.bg,
        opacity: visivel ? 1 : 0,
        transform: visivel ? "translateY(0)" : "translateY(16px)",
        transition:
          "opacity var(--motion-base) var(--ease-out-quart), transform var(--motion-base) var(--ease-out-quart)",
      }}
    >
      <header
        className="sticky top-0 z-10 flex items-center gap-2 px-3 py-2"
        style={{ background: C.panel, borderBottom: `1px solid ${C.border}` }}
      >
        <button
          type="button"
          onClick={onFechar}
          aria-label="Voltar"
          className="btn-press w-11 h-11 flex items-center justify-center rounded-xl"
          style={{ color: C.ink }}
        >
          <ArrowLeft size={20} />
        </button>
        <div className="min-w-0">
          <h1 className="text-[17px] font-bold truncate" style={{ color: C.ink }}>
            {reserva?.nome || "Pedido"}
          </h1>
          <Nota cor={C.inkSoft}>{c?.telefone}</Nota>
        </div>
      </header>

      <div className="mx-auto max-w-xl px-3 py-3 space-y-4">
        {p.erro && (
          <ErrorBanner onRetry={p.recarregar}>
            {mensagemAmigavel(p.erro, "Não foi possível carregar o pedido.")}
          </ErrorBanner>
        )}
        {p.carregando && [220, 120, 180].map((h) => <Skeleton key={h} height={h} rounded={12} />)}
        {c && (
          <>
            <Secao titulo="Reserva atual">
              {reservas.length > 1 && (
                <Field label="Qual reserva">
                  <Select value={reserva.id} onChange={(e) => setEscolhida(e.target.value)}>
                    {reservas.map((r) => (
                      <option key={r.id} value={r.id}>
                        {`${r.data ? fmtDate(r.data) : "sem data"} · ${r.direcao ?? "encomenda"} · ${r.status}`}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              {ativa ? (
                <FormDaReserva
                  // relê o formulário quando a reserva muda no banco
                  key={`${reserva.id}-${reserva.atualizadoEm}`}
                  reserva={reserva}
                  trips={trips}
                  peloBot={peloBot}
                  onSalvar={(m, comoCorrecao) =>
                    p.salvar(
                      reserva.id,
                      m,
                      comoCorrecao
                        ? correcaoDoPedido({
                            linhas: m.linhas,
                            contexto: c,
                            reservaId: reserva.id,
                            pendenciaId: alvo.pendenciaId,
                            peloBot,
                          })
                        : null,
                    )
                  }
                  onCancelar={() => p.cancelar(reserva.id)}
                />
              ) : (
                <Nota cor={C.inkSoft}>
                  {reserva ? "Esta reserva está cancelada." : "Nenhuma reserva para este pedido."}
                </Nota>
              )}
            </Secao>

            <Secao titulo="Sugestão da IA">
              <button
                type="button"
                disabled={p.ia.pensando}
                onClick={() => p.analisar(ativa ? reserva : null)}
                className={`${botao} w-full flex items-center justify-center gap-2`}
                style={{ background: C.panel2, color: C.ink, border: `1px solid ${C.border}` }}
              >
                <Sparkles size={16} /> {p.ia.pensando ? "Analisando" : "Analisar com IA"}
              </button>
              {p.ia.pensando && <ProgressBar />}
              {p.ia.erro && (
                <p role="alert" className="text-[13px] mt-2" style={{ color: C.red }}>
                  {mensagemAmigavel(p.ia.erro, "A IA não respondeu.")}
                </p>
              )}
              {p.ia.texto && (
                <p className="text-[14px] mt-2 whitespace-pre-wrap" style={{ color: C.ink }}>
                  {p.ia.texto}
                </p>
              )}
              {p.ia.acoes.map((a) => (
                <CartaoDeAcao
                  key={a.id}
                  acao={a}
                  onConfirmar={(acao) => p.aceitar(acao, { peloBot, reservaId: reserva?.id })}
                  onDescartar={p.recusar}
                />
              ))}
            </Secao>

            <OQueOBotEntendeu contexto={c} trips={trips} />

            {(c.auditoria.length > 0 || c.pendencias.length > 0) && (
              <Secao titulo="Auditor e pendências">
                {c.auditoria.map((a) => (
                  <p key={a.em} className="text-[13px] mb-1.5" style={{ color: C.ink }}>
                    Auditor ({a.resultado}): {a.achado || "sem achado"}
                  </p>
                ))}
                {c.pendencias.map((t) => (
                  <p key={t.id} className="text-[13px] mb-1.5" style={{ color: C.ink }}>
                    {t.assunto}
                    <Nota>{t.detail}</Nota>
                  </p>
                ))}
              </Secao>
            )}

            <Secao titulo="Conversa">
              {c.conversa.length === 0 && <Nota>Sem conversa guardada.</Nota>}
              <ol className="space-y-2">
                {c.conversa.map((m) => (
                  <li key={`${m.em}-${m.texto}`} className="text-[13px]" style={{ color: C.ink }}>
                    <Nota>
                      {QUEM[m.quem] ?? m.quem} · {fmtDataHora(m.em)}
                    </Nota>
                    <span className="whitespace-pre-wrap">{m.texto}</span>
                  </li>
                ))}
              </ol>
            </Secao>
          </>
        )}
      </div>
    </div>
  );
}
