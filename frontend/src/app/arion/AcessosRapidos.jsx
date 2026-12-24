// Acessos rápidos da tela ARION (issue #841, passo 3.3): fileira discreta que rola de lado.
// Item que leva a outra tela só aparece se o papel enxerga essa tela (`telas`: ids ou objetos com `id`).
import {
  BarChart3,
  Calendar,
  Gauge,
  GraduationCap,
  History,
  ListChecks,
  NotebookText,
} from "lucide-react";

const ENSINAR = "Ensine ao Arion: ";
const ANALISE = "Como foi o atendimento hoje?";

// `ir`: telas que servem de destino (a primeira que o papel enxerga); `preencher`: texto para a entrada.
const ITENS = [
  { chave: "reservas", rotulo: "Reservas", icone: Calendar, ir: ["agenda"] },
  { chave: "ensinar", rotulo: "Ensinar Arion", icone: GraduationCap, preencher: ENSINAR },
  { chave: "analises", rotulo: "Análises", icone: BarChart3, preencher: ANALISE },
  {
    chave: "pendencias",
    rotulo: "Pendências",
    icone: ListChecks,
    ir: ["pendencias", "atendimento"],
  },
  { chave: "desempenho", rotulo: "Desempenho", icone: Gauge, ir: ["sistema"] },
  { chave: "historico", rotulo: "Histórico de operações", icone: History, historico: true },
  { chave: "memoria", rotulo: "Memória", icone: NotebookText, memoria: true },
];

export default function AcessosRapidos({
  telas = [],
  papel,
  onIr,
  onPreencher,
  onHistorico,
  onMemoria,
}) {
  const ids = new Set(telas.map((t) => t?.id ?? t));
  const visiveis = ITENS.map((item) => ({
    ...item,
    destino: item.ir?.find((id) => ids.has(id)),
  }))
    .filter((item) => !item.ir || item.destino)
    // ensinar grava: o financeiro só consulta (mesma regra das sugestões de boas-vindas)
    .filter((item) => !(item.chave === "ensinar" && papel === "financeiro"));

  return (
    <nav className="ar-acessos" aria-label="Acessos rápidos">
      {visiveis.map(({ chave, rotulo, icone: Icone, destino, preencher, historico, memoria }) => (
        <button
          key={chave}
          type="button"
          className="ar-acesso btn-press"
          onClick={() => {
            if (destino) onIr?.(destino);
            else if (historico) onHistorico?.();
            else if (memoria) onMemoria?.();
            else onPreencher?.(preencher);
          }}
        >
          <Icone size={16} aria-hidden="true" />
          {rotulo}
        </button>
      ))}
    </nav>
  );
}
