import { Wallet } from "lucide-react";
import { useState } from "react";
import { PERIODOS_DO_CUSTO, dolar, nivelDoCusto, nomeDaOrigem } from "../../domain/custoDaIa.js";
import { useCustoDaIa } from "../../hooks/useCustoDaIa.js";
import { mensagemAmigavel } from "../../lib/erros.js";
import { FadeIn, Skeleton, SkeletonStat, Stagger } from "../../ui/motion/index.js";
import { C, Card, ErrorBanner } from "../tabShared.jsx";

// Issue #566: quanto a IA gastou hoje e no período, por parte do bot, com aviso
// quando o dia passa do limite (settings.limite_custo_ia_dia).

const COR_DO_NIVEL = { ok: C.rota, perto: C.warn, passou: C.red };

function Numero({ rotulo, valor, cor }) {
  return (
    <div className="rounded-lg p-3" style={{ background: C.panel2 }}>
      <div className="text-xs" style={{ color: C.inkSoft }}>
        {rotulo}
      </div>
      <div className="text-xl font-semibold tabular-nums" style={{ color: cor ?? C.ink }}>
        {valor}
      </div>
    </div>
  );
}

export default function SistemaBotCusto() {
  const [dias, setDias] = useState(7);
  const { dados, carregando, erro, recarregar } = useCustoDaIa(dias);
  const nivel = nivelDoCusto(dados?.hoje, dados?.limite_dia);

  return (
    <Card>
      <div className="flex items-center justify-between gap-2 mb-1">
        <div className="text-sm font-semibold flex items-center gap-2">
          <Wallet size={16} style={{ color: C.inkSoft }} /> Custo da IA
        </div>
        <fieldset className="flex gap-1 border-0 p-0 m-0" aria-label="Período do custo">
          {PERIODOS_DO_CUSTO.map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={dias === d}
              onClick={() => setDias(d)}
              className="btn-press text-xs px-2 py-1 rounded-md"
              style={
                dias === d
                  ? {
                      background: C.amberSoft,
                      color: C.brandText,
                      border: `1px solid ${C.amber}66`,
                    }
                  : { background: C.panel2, color: C.inkSoft, border: `1px solid ${C.border}` }
              }
            >
              {d} dias
            </button>
          ))}
        </fieldset>
      </div>
      <p className="text-xs mb-3" style={{ color: C.inkSoft }}>
        Quanto o bot gastou de IA (em dólar, como cobra a Anthropic). A fatura do cartão pode
        mostrar um pouco mais.
      </p>

      {erro && (
        <ErrorBanner onRetry={recarregar} className="mb-3">
          {mensagemAmigavel(erro, "Não foi possível ler o custo da IA.")}
        </ErrorBanner>
      )}

      {carregando && !dados && (
        <div aria-label="Carregando o custo da IA">
          <div className="grid grid-cols-2 gap-2 mb-3">
            <SkeletonStat />
            <SkeletonStat />
          </div>
          <Skeleton height={14} width="70%" />
        </div>
      )}

      {dados && (
        <FadeIn>
          <div className="grid grid-cols-2 gap-2 mb-2">
            <Numero rotulo="Hoje" valor={dolar(dados.hoje)} cor={COR_DO_NIVEL[nivel]} />
            <Numero rotulo={`Últimos ${dados.dias} dias`} valor={dolar(dados.periodo)} />
          </div>
          {nivel !== "ok" && (
            <output className="block text-xs mb-3" style={{ color: COR_DO_NIVEL[nivel] }}>
              {nivel === "passou"
                ? `Hoje passou do limite de ${dolar(dados.limite_dia)} por dia.`
                : `Hoje está perto do limite de ${dolar(dados.limite_dia)} por dia.`}
            </output>
          )}
          {dados.por_origem?.length > 0 && (
            <Stagger className="space-y-1" maxItems={8}>
              {dados.por_origem.map((o) => (
                <div
                  key={o.origem}
                  className="flex justify-between gap-2 rounded-lg px-2.5 py-2 text-xs"
                  style={{ background: C.panel2 }}
                >
                  <span style={{ color: C.ink }}>{nomeDaOrigem(o.origem)}</span>
                  <span className="tabular-nums" style={{ color: C.inkSoft }}>
                    hoje {dolar(o.hoje)} · período {dolar(o.periodo)}
                  </span>
                </div>
              ))}
            </Stagger>
          )}
        </FadeIn>
      )}
    </Card>
  );
}
