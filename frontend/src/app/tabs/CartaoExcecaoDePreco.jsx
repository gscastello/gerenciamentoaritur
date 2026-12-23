import { useState } from "react";
import { useAuth } from "../../auth/AuthProvider.jsx";
import { haQuantoTempo } from "../../domain/botAprendizado.js";
import { useExcecoesDePreco } from "../../hooks/useExcecoesDePreco.js";
import { mensagemAmigavel } from "../../lib/erros.js";
import { FadeIn, Skeleton } from "../../ui/motion/index.js";
import { C, ErrorBanner, Pill } from "../tabShared.jsx";

// Exceção de preço (§3.2): o preço é o da tabela; um valor diferente só entra se o admin aprovar aqui. Só admin. Quem pediu e quem
// decidiu ficam gravados no banco (auditoria); a tela só mostra e manda a decisão.

const reais = (v) =>
  v == null
    ? "sem preço na tabela"
    : v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

function Linha({ e, emAcao, onDecidir }) {
  const pendente = e.estado === "pendente";
  return (
    <div
      className="rounded-lg p-3 text-xs"
      style={{ background: C.panel2 }}
      data-testid={pendente ? "excecao-pendente" : "excecao-decidida"}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        {!pendente && (
          <Pill color={C.inkSoft}>{e.estado === "aprovada" ? "Aprovada" : "Recusada"}</Pill>
        )}
        <span style={{ color: C.inkFaint }}>{haQuantoTempo(e.criada_em)}</span>
      </div>
      <dl className="m-0 mt-1 space-y-0.5">
        <div style={{ color: C.inkSoft }}>Valor oficial: {reais(e.valor_oficial)}</div>
        <div style={{ color: C.ink }}>Valor pedido: {reais(e.valor_solicitado)}</div>
        <div style={{ color: C.inkSoft, overflowWrap: "anywhere" }}>Motivo: {e.justificativa}</div>
        <div style={{ color: C.inkSoft }}>Pediu: {e.pediu ?? "não identificado"}</div>
        {!pendente && (
          <div style={{ color: C.inkSoft }}>
            {e.estado === "aprovada" ? "Aprovou" : "Recusou"}: {e.decidiu ?? "não identificado"}
          </div>
        )}
      </dl>
      {pendente && (
        <div className="flex gap-2 mt-2">
          {[
            ["Aprovar", true],
            ["Recusar", false],
          ].map(([rotulo, aprovar]) => (
            <button
              key={rotulo}
              type="button"
              disabled={emAcao}
              onClick={() => onDecidir(e.id, aprovar)}
              className="btn-press toque-at flex-1 text-xs px-3 py-2 rounded-md min-h-[44px]"
              style={{ background: C.panel, color: C.ink, border: `1px solid ${C.border}` }}
            >
              {rotulo}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function CartaoExcecaoDePreco() {
  const { role } = useAuth();
  const admin = role === "admin";
  const { dados, carregando, erro, recarregar, decidir, decidindo } = useExcecoesDePreco({
    enabled: admin,
  });
  const [aviso, setAviso] = useState("");
  if (!admin) return null;

  const onDecidir = async (id, aprovar) => {
    setAviso("");
    try {
      const r = await decidir(id, aprovar);
      if (!r.ok) setAviso(r.mensagem || "Não foi possível registrar a decisão.");
    } catch (e) {
      setAviso(mensagemAmigavel(e, "Não foi possível registrar a decisão."));
    }
    recarregar();
  };

  return (
    <div className="mt-4" data-testid="arion-excecoes">
      <div className="text-[13px] font-semibold mb-2" style={{ color: C.ink }}>
        Exceções de preço
      </div>
      {erro && (
        <ErrorBanner onRetry={recarregar} className="mb-2">
          {mensagemAmigavel(erro, "Não foi possível ler as exceções de preço.")}
        </ErrorBanner>
      )}
      {aviso && (
        <ErrorBanner onDismiss={() => setAviso("")} className="mb-2">
          {aviso}
        </ErrorBanner>
      )}
      {carregando && !dados && (
        <div aria-label="Carregando as exceções de preço">
          <Skeleton height={96} />
        </div>
      )}
      {dados && (
        <FadeIn>
          {dados.pendentes.length === 0 ? (
            <div className="text-xs" style={{ color: C.inkFaint }}>
              Nenhuma exceção de preço esperando decisão.
            </div>
          ) : (
            <div className="space-y-2">
              {dados.pendentes.map((e) => (
                <Linha key={e.id} e={e} emAcao={decidindo} onDecidir={onDecidir} />
              ))}
            </div>
          )}
          {dados.decididas.length > 0 && (
            <div className="space-y-2 mt-3">
              <div className="text-xs" style={{ color: C.inkSoft }}>
                Últimas decididas
              </div>
              {dados.decididas.map((e) => (
                <Linha key={e.id} e={e} emAcao onDecidir={() => {}} />
              ))}
            </div>
          )}
        </FadeIn>
      )}
    </div>
  );
}
