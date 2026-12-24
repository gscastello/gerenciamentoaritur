// Autorização central das ferramentas (prompt mestre seção 9, plano 2.4). PURA. Um ponto só decide quem pode chamar o quê.
// O BANCO continua a autoridade (fn_assistente_pode em database/193 + RLS): aqui só se evita propor o que seria recusado e se
// filtra a lista de ferramentas enviada ao modelo por papel. Um teste (autorizacaoPura.test.ts) lê o SQL e quebra se a matriz derivar.
import { rotear } from "./roteador.ts";
import type { TipoDeProposta } from "./propostaPura.ts";

type Papeis = readonly string[];
const EQUIPE: Papeis = ["admin", "atendente", "financeiro"];
const ADMIN_E_ATENDENTE: Papeis = ["admin", "atendente"];

/** Espelho de fn_assistente_pode(papel, tipo) — database/193. Tipos de exceção de preço não são ferramentas, mas entram na matriz. */
export const PAPEIS_POR_TIPO: Readonly<Record<TipoDeProposta | "solicitar_excecao_preco" | "aprovar_excecao_preco", Papeis>> = {
  criar: ADMIN_E_ATENDENTE,
  mudar: ADMIN_E_ATENDENTE,
  cancelar: ADMIN_E_ATENDENTE,
  lancar_rascunho: ADMIN_E_ATENDENTE,
  descartar_rascunho: ADMIN_E_ATENDENTE,
  costume: ADMIN_E_ATENDENTE,
  instruir_cliente: ADMIN_E_ATENDENTE,
  ensinar: ADMIN_E_ATENDENTE,
  ensinar_lugar: ADMIN_E_ATENDENTE,
  resolver_pendencia: ADMIN_E_ATENDENTE,
  memoria_salvar: ADMIN_E_ATENDENTE,
  memoria_corrigir: ADMIN_E_ATENDENTE,
  memoria_remover: ADMIN_E_ATENDENTE,
  solicitar_excecao_preco: ADMIN_E_ATENDENTE,
  aprovar_excecao_preco: ["admin"],
};

/** Ferramentas SEM proposta (consulta, fila de correções, consultas do Arion): quem pode chamar. */
export const PAPEIS_DA_FERRAMENTA: Readonly<Record<string, Papeis>> = {
  buscar_cliente: EQUIPE,
  procurar_reserva: EQUIPE,
  ler_conversa: ["admin"],
  reservas_do_dia: EQUIPE,
  vagas: EQUIPE,
  calcular_valor: EQUIPE,
  pendencias: EQUIPE,
  onde_fica: EQUIPE,
  financeiro: ["admin", "financeiro"],
  conferir_agendados: ["admin"],
  endereco_de_costume: EQUIPE,
  consultar_memoria: ADMIN_E_ATENDENTE, // financeiro e motorista não têm memória administrativa
  analisar: ["admin"],
  metricas: ["admin"],
  consultar_licoes: ADMIN_E_ATENDENTE, // financeiro e motorista não veem o que o bot aprendeu
  registrar_correcao: EQUIPE,
  propor_retomar_operacao: ADMIN_E_ATENDENTE, // o banco confere o papel pelo tipo original ao propor (fn_assistente_pode)
  rpc_arion_painel: ["admin"],
  rpc_arion_qualidade: ["admin"],
  bot_correcoes: ["admin"],
};

/** Na voz o banco é lido como servidor (service_role ignora RLS): o que o papel não pode ver tem que ser barrado ANTES de ler. */
export const PAPEIS_DA_FERRAMENTA_NA_VOZ: Readonly<Record<string, Papeis>> = {
  buscar_cliente: ADMIN_E_ATENDENTE, // devolve telefone do cliente
};

export type Autorizada = { ok: true } | { ok: false; erro: string };

export function autorizar(papel: string, nomeDaFerramenta: string, o: { servidor: boolean }): Autorizada {
  const r = rotear(nomeDaFerramenta);
  if (!r.ok) return { ok: false, erro: r.erro };
  if (r.rota.natureza === "execucao") return { ok: false, erro: "Gravar só acontece por proposta confirmada." };
  const papeis = r.rota.tipo
    ? PAPEIS_POR_TIPO[r.rota.tipo]
    : (o.servidor && PAPEIS_DA_FERRAMENTA_NA_VOZ[nomeDaFerramenta]) || PAPEIS_DA_FERRAMENTA[nomeDaFerramenta] || [];
  return papeis.includes(papel) ? { ok: true } : { ok: false, erro: `Sem permissão para ${nomeDaFerramenta} com o papel ${papel || "desconhecido"}.` };
}

/** Lista de ferramentas que o modelo enxerga: só as que o papel pode chamar (financeiro não recebe propor_*). */
export function ferramentasPermitidas<T extends { name: string }>(lista: readonly T[], papel: string, o: { servidor: boolean }): T[] {
  return lista.filter((f) => autorizar(papel, f.name, o).ok);
}
