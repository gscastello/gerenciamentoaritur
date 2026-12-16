import { Copy } from "lucide-react";
import { useState } from "react";
import { frasePraEnsinar, resumoDeBairros, textoDoPorcento } from "../../domain/arionPainel.js";
import { useBairrosSemMapeamento } from "../../hooks/useBairrosSemMapeamento.js";
import { FadeIn, Skeleton } from "../../ui/motion/index.js";
import { useAbrirAssistente } from "../assistente/contexto.jsx";
import { C } from "../tabShared.jsx";

// Bairros que a busca em casa escreve e a tabela de preços e os apelidos não cobrem (database/172).
// "Ensinar" copia a frase e abre o Assistente: o bot só aprende com a confirmação do dono, sem IA aqui.

export default function CartaoBairrosSemMapeamento() {
  const { dados, carregando, erro } = useBairrosSemMapeamento(90);
  const { abrir } = useAbrirAssistente();
  const [copiado, setCopiado] = useState(null);

  const ensinar = async (nome) => {
    try {
      await navigator.clipboard?.writeText(frasePraEnsinar(nome));
      setCopiado(nome);
    } catch {
      setCopiado(null);
    }
    abrir();
  };

  const cob = resumoDeBairros(dados?.cobertura);
  const lista = dados?.sem_mapeamento ?? [];
  const orfaos = dados?.apelidos_orfaos ?? [];

  return (
    <div className="mt-4" data-testid="arion-bairros">
      <div className="text-[13px] font-semibold mb-2" style={{ color: C.ink }}>
        Bairros sem mapeamento
      </div>
      {carregando && !dados && <Skeleton height={96} />}
      {erro && !dados && (
        <div className="text-xs" style={{ color: C.inkSoft }}>
          Não foi possível ler este dado.
        </div>
      )}
      {dados && (
        <FadeIn>
          <div className="rounded-lg p-3 text-xs" style={{ background: C.panel2 }}>
            <div className="text-xl font-semibold" style={{ color: C.ink }}>
              {textoDoPorcento(cob.pelaTabela)}
            </div>
            <div style={{ color: C.inkSoft }}>
              da busca em casa já está na tabela de preços (últimos {dados.dias} dias, {cob.total}{" "}
              reserva(s)). Fora da tabela: {textoDoPorcento(cob.foraDaTabela)}; sem bairro:{" "}
              {textoDoPorcento(cob.semBairro)}.
            </div>
          </div>
          <div className="mt-2 space-y-2">
            {lista.length === 0 && (
              <div className="text-xs" style={{ color: C.inkFaint }}>
                Nenhum bairro fora da tabela no período.
              </div>
            )}
            {lista.slice(0, 10).map((b) => (
              <div
                key={b.bairro}
                className="rounded-lg p-3 text-xs flex items-center gap-2"
                style={{ background: C.panel2 }}
                data-testid="arion-bairro-sem-mapa"
              >
                <div className="min-w-0 flex-1">
                  <div className="font-medium" style={{ color: C.ink, overflowWrap: "anywhere" }}>
                    {b.bairro}
                  </div>
                  <div style={{ color: C.inkSoft }}>
                    {b.reservas} reserva(s)
                    {b.sem_valor > 0 && ` · ${b.sem_valor} sem valor`}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => ensinar(b.bairro)}
                  className="btn-press toque-at shrink-0 flex items-center gap-1 text-xs px-3 py-1.5 rounded-md"
                  style={{ background: C.panel, color: C.ink, border: `1px solid ${C.border}` }}
                >
                  <Copy size={12} /> {copiado === b.bairro ? "Copiado" : "Ensinar"}
                </button>
              </div>
            ))}
          </div>
          {orfaos.length > 0 && (
            <div className="mt-2" data-testid="arion-apelidos-orfaos">
              <div className="text-xs mb-1" style={{ color: C.inkSoft }}>
                Apelidos que apontam para um bairro que não está na tabela:
              </div>
              {orfaos.map((o) => (
                <div
                  key={o.apelido}
                  className="text-xs"
                  style={{ color: C.ink, overflowWrap: "anywhere" }}
                >
                  {o.apelido} → {o.bairro}
                </div>
              ))}
            </div>
          )}
        </FadeIn>
      )}
    </div>
  );
}
