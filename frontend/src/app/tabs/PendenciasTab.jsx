import { Check, ClipboardList, MessageCircle, PhoneCall, Plus, Sparkles, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { mensagemAmigavel } from "../../lib/erros.js";
import { Skeleton, useReducedMotion } from "../../ui/motion/index.js";
import { useAbrirPedido } from "../pedido/contexto.jsx";
import { C, Card, ErrorBanner, Header, TextInput, digitos, tempoRelativo } from "../tabShared.jsx";

/* ===================== PENDÊNCIAS (fila de atendimento) ===================== */
// Atendimentos que precisam da equipe: o bot de WhatsApp transferiu, ou
// alguém abriu à mão ("ligar de volta para o cliente X"). Cada pendência
// nova também toca o sino (database/32).
export default function PendenciasTab({ pend, deepLink = null, onAssistente = null }) {
  const abrirPedido = useAbrirPedido();
  const [novo, setNovo] = useState({ subject: "", detail: "", phone: "" });
  // tocar num passageiro da faixa vermelha abre aqui, na pendência dele (issue #476)
  const destacada = deepLink?.kind === "pendencia" ? deepLink.id : null;
  const reduzir = useReducedMotion();
  const cartoes = useRef({});
  const existe = !!destacada && pend.pendencias.some((p) => p.id === destacada);
  useEffect(() => {
    if (!destacada || !existe) return;
    cartoes.current[destacada]?.scrollIntoView?.({
      block: "center",
      behavior: reduzir ? "auto" : "smooth",
    });
  }, [destacada, existe, reduzir, deepLink?.at]);
  const [formAberto, setFormAberto] = useState(false);
  const [erro, setErro] = useState("");
  const limparTodas = async () => {
    if (
      !window.confirm(
        `Marcar as ${pend.pendencias.length} pendências abertas como resolvidas? Elas continuam no histórico.`,
      )
    )
      return;
    setErro("");
    try {
      await pend.resolverTodas();
    } catch (e) {
      setErro(mensagemAmigavel(e, "Não foi possível limpar as pendências."));
    }
  };
  const abrir = async () => {
    if (!novo.subject.trim()) return;
    setErro("");
    try {
      await pend.abrir({
        subject: novo.subject.trim(),
        detail: novo.detail.trim(),
        phone: novo.phone.trim() || null,
      });
      setNovo({ subject: "", detail: "", phone: "" });
      setFormAberto(false);
    } catch (e) {
      setErro(mensagemAmigavel(e, "Não foi possível abrir a pendência."));
    }
  };
  const resolver = async (id) => {
    setErro("");
    try {
      await pend.resolver(id);
    } catch (e) {
      setErro(mensagemAmigavel(e, "Não foi possível tirar da lista."));
    }
  };
  const fonte = (s) => (s === "whatsapp" ? "WhatsApp" : s === "sistema" ? "Sistema" : "Manual");
  return (
    <div>
      <Header
        title="Pendências"
        subtitle="Atendimentos que precisam da equipe — do bot de WhatsApp ou abertos à mão."
      />
      <div className="px-4 md:px-10 pb-10 space-y-4 stagger">
        {erro && <ErrorBanner onDismiss={() => setErro("")}>{erro}</ErrorBanner>}
        {pend.error && (
          <ErrorBanner onRetry={pend.recarregar}>
            {mensagemAmigavel(pend.error, "Não foi possível carregar as pendências.")}
          </ErrorBanner>
        )}

        {/* o formulário abre no botão (auditoria, issue #397): a lista vem primeiro */}
        {!formAberto && (
          <button
            type="button"
            onClick={() => setFormAberto(true)}
            className="btn-press flex items-center gap-1.5 text-[13px] px-3.5 min-h-[40px] rounded-xl border font-semibold"
            style={{ background: C.panel2, borderColor: C.border, color: C.ink }}
          >
            <Plus size={15} /> Nova pendência
          </button>
        )}
        {formAberto && (
          <Card className="anim-slideDown">
            <div
              className="flex items-center justify-between text-sm font-semibold mb-2"
              style={{ color: C.ink }}
            >
              Nova pendência
              <button
                type="button"
                onClick={() => setFormAberto(false)}
                aria-label="Fechar a nova pendência"
                className="btn-press w-9 h-9 rounded-lg flex items-center justify-center"
                style={{ color: C.inkSoft }}
              >
                <X size={16} />
              </button>
            </div>
            <div className="grid sm:grid-cols-3 gap-2">
              <TextInput
                autoFocus
                placeholder="Assunto (ex.: ligar de volta)"
                value={novo.subject}
                onChange={(e) => setNovo({ ...novo, subject: e.target.value })}
              />
              <TextInput
                placeholder="Telefone (opcional)"
                value={novo.phone}
                onChange={(e) => setNovo({ ...novo, phone: e.target.value })}
              />
              <TextInput
                placeholder="Detalhe (opcional)"
                value={novo.detail}
                onChange={(e) => setNovo({ ...novo, detail: e.target.value })}
              />
            </div>
            <button
              type="button"
              onClick={abrir}
              disabled={!novo.subject.trim()}
              className="btn-press mt-2 text-xs px-3 py-2 rounded-lg font-medium"
              style={{
                background: novo.subject.trim() ? C.amber : C.border,
                color: novo.subject.trim() ? C.onBrand : C.inkFaint,
              }}
            >
              Abrir pendência
            </button>
          </Card>
        )}

        {pend.loading && pend.pendencias.length === 0 && (
          <div className="space-y-4">
            {[0, 1].map((i) => (
              <Skeleton key={i} height={96} rounded={12} />
            ))}
          </div>
        )}
        {!pend.loading && !pend.error && pend.pendencias.length === 0 && (
          <p className="py-4 text-[13px]" style={{ color: C.inkFaint }}>
            Nenhuma pendência aberta.
          </p>
        )}
        {pend.pendencias.length > 1 && (
          <div className="flex justify-end">
            <button
              type="button"
              onClick={limparTodas}
              className="btn-press text-xs px-3 py-1.5 rounded-lg font-semibold"
              style={{ background: C.panel2, color: C.ink, border: `1px solid ${C.border}` }}
            >
              Tirar todas da lista ({pend.pendencias.length})
            </button>
          </div>
        )}
        {destacada && !existe && !pend.loading && (
          <p
            className="text-[13px]"
            style={{ color: C.inkFaint }}
            data-testid="pendencia-ja-resolvida"
          >
            Essa pendência já foi resolvida.
          </p>
        )}
        {pend.pendencias.map((p) => {
          const tel = digitos(p.phone);
          const aberta = p.id === destacada;
          return (
            <div
              key={p.id}
              ref={(el) => {
                cartoes.current[p.id] = el;
              }}
              data-pendencia={p.id}
              data-destacada={aberta ? "true" : undefined}
              className="rounded-2xl"
              style={
                aberta
                  ? {
                      boxShadow: `0 0 0 2px ${C.red}`,
                      transition: reduzir ? "none" : "box-shadow 240ms var(--ease-out-quart)",
                    }
                  : undefined
              }
            >
              <Card>
                <div
                  className="text-sm font-semibold"
                  style={{ color: C.ink, overflowWrap: "anywhere" }}
                >
                  {p.assunto}
                </div>
                {p.detail && (
                  <div
                    className="text-xs mt-0.5"
                    style={{ color: C.inkSoft, overflowWrap: "anywhere" }}
                  >
                    {p.detail}
                  </div>
                )}
                <div
                  className="text-[11px] mt-1 flex flex-wrap items-center gap-1.5"
                  style={{ color: C.inkFaint }}
                >
                  <span>{fonte(p.source)}</span>
                  {p.cliente && <span>· {p.cliente}</span>}
                  {p.phone && <span>· {p.phone}</span>}
                  <span>· {tempoRelativo(p.created_at)}</span>
                  {p.aberto_por && <span>· por {p.aberto_por}</span>}
                </div>
                {/* resolver de verdade é com o assistente; "Já resolvi" só tira da lista (issue #516) */}
                {onAssistente && (
                  <button
                    type="button"
                    onClick={() => onAssistente(p)}
                    className="btn-press mt-3 w-full md:w-auto md:px-5 flex items-center justify-center gap-2 min-h-[46px] rounded-xl text-[14px] font-semibold"
                    style={{ background: C.brand, color: C.onBrand }}
                  >
                    <Sparkles size={16} /> Resolver com o assistente
                  </button>
                )}
                <div className="mt-2 flex items-center gap-2 flex-wrap">
                  {abrirPedido && (p.phone || p.meta?.reservation_id) && (
                    <button
                      type="button"
                      onClick={() => abrirPedido({ pendenciaId: p.id })}
                      className="btn-press flex items-center gap-1.5 text-[13px] px-3 min-h-[44px] rounded-xl font-semibold"
                      style={{ background: C.panel2, color: C.ink }}
                    >
                      <ClipboardList size={14} /> Ver pedido
                    </button>
                  )}
                  {tel && (
                    <a
                      href={`https://wa.me/55${tel}`}
                      target="_blank"
                      rel="noreferrer"
                      className="btn-press flex items-center gap-1.5 text-[13px] px-3 min-h-[44px] rounded-xl"
                      style={{ background: C.panel2, color: C.ink }}
                    >
                      <MessageCircle size={14} /> WhatsApp
                    </a>
                  )}
                  {tel && (
                    <a
                      href={`tel:${tel}`}
                      className="btn-press flex items-center gap-1.5 text-[13px] px-3 min-h-[44px] rounded-xl"
                      style={{ background: C.panel2, color: C.inkSoft }}
                    >
                      <PhoneCall size={13} /> Ligar
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => resolver(p.id)}
                    className="btn-press flex items-center gap-1.5 text-[13px] px-3 min-h-[44px] rounded-xl font-semibold"
                    style={{ background: C.panel, color: C.ink, border: `1px solid ${C.border}` }}
                  >
                    <Check size={14} /> Já resolvi
                  </button>
                </div>
              </Card>
            </div>
          );
        })}
      </div>
    </div>
  );
}
