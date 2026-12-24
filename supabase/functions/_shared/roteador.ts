// Roteador = tabela de despacho (prompt mestre 4.1, plano 2.2). PURO, sem chamada de IA: a IA escolhe a ferramenta
// (AGENTS §8); aqui só se decide de qual motor ela é e qual a natureza. O roteador NUNCA concede permissão: quem
// diz quem pode é autorizacaoPura.ts (espelho de fn_assistente_pode) e, por último, o banco.
import type { Motor } from "./contratoArion.ts";
import type { TipoDeProposta } from "./propostaPura.ts";

/** consulta = só lê · preparacao = monta proposta/fila, não muda reserva · execucao = só o executor do banco, por proposta confirmada. */
export type Natureza = "consulta" | "preparacao" | "execucao";
export type Rota = { motor: Motor; natureza: Natureza; operacao: string; tipo?: TipoDeProposta };

const consulta = (operacao: string, motor: Motor = "assistente"): Rota => ({ motor, natureza: "consulta", operacao });
const propor = (tipo: TipoDeProposta, motor: Motor = "assistente"): Rota => ({ motor, natureza: "preparacao", operacao: `propor_${tipo}`, tipo });

/** Ferramentas que o modelo pode chamar (todas as de FERRAMENTAS_DO_ASSISTENTE) e as consultas do Arion expostas à equipe. */
export const ROTAS: Readonly<Record<string, Rota>> = {
  buscar_cliente: consulta("buscar_cliente"),
  procurar_reserva: consulta("procurar_reserva"),
  ler_conversa: consulta("ler_conversa"),
  reservas_do_dia: consulta("reservas_do_dia"),
  vagas: consulta("vagas"),
  calcular_valor: consulta("calcular_valor"),
  pendencias: consulta("pendencias"),
  onde_fica: consulta("onde_fica"),
  financeiro: consulta("financeiro"),
  conferir_agendados: consulta("conferir_agendados"),
  endereco_de_costume: consulta("endereco_de_costume"),
  // memória da administração (207): consultar lê direto; guardar, corrigir e esquecer só por proposta confirmada
  consultar_memoria: consulta("consultar_memoria"),
  // lições do atendente (Fase 4): só leitura; o ensino em si é propor_licao (proposta + confirmação)
  consultar_licoes: consulta("consultar_licoes", "arion"),
  // análises e métricas do Arion pela conversa (Fase 5): só leitura, só admin, números com amostra
  analisar: consulta("analisar", "arion"),
  metricas: consulta("metricas", "arion"),
  // fila de correções do Claude: grava em bot_correcoes, nunca em reserva (por isso preparação, não execução)
  registrar_correcao: { motor: "assistente", natureza: "preparacao", operacao: "registrar_correcao" },
  // retomar: abre proposta NOVA igual à que falhou (o tipo e o papel conferem de novo no banco ao propor); nada executa aqui
  propor_retomar_operacao: { motor: "assistente", natureza: "preparacao", operacao: "propor_retomar_operacao" },
  propor_reserva: propor("criar"),
  propor_mudanca: propor("mudar"),
  propor_cancelamento: propor("cancelar"),
  propor_lancar_rascunho: propor("lancar_rascunho"),
  propor_descartar_rascunho: propor("descartar_rascunho"),
  propor_costume: propor("costume"),
  propor_instrucao_cliente: propor("instruir_cliente"),
  propor_resolver_pendencia: propor("resolver_pendencia"),
  propor_memoria_salvar: propor("memoria_salvar"),
  propor_memoria_corrigir: propor("memoria_corrigir"),
  propor_memoria_remover: propor("memoria_remover"),
  // ensinar o atendente: proposta do motor Arion (as RPCs são do Arion), executada pelo mesmo executor
  propor_licao: propor("ensinar", "arion"),
  propor_lugar: propor("ensinar_lugar", "arion"),
  // consultas do Arion para a equipe: só pelas RPCs de painel
  rpc_arion_painel: consulta("painel", "arion"),
  rpc_arion_qualidade: consulta("qualidade", "arion"),
  bot_correcoes: consulta("correcoes", "arion"),
};

/** O que de fato grava reserva/cadastro: SÓ roda dentro do executor do banco, depois do "Confirmar" (rpc_assistente_decidir). */
export const ROTAS_DE_EXECUCAO: Readonly<Record<TipoDeProposta, Rota>> = {
  criar: { motor: "assistente", natureza: "execucao", operacao: "criar", tipo: "criar" },
  mudar: { motor: "assistente", natureza: "execucao", operacao: "mudar", tipo: "mudar" },
  cancelar: { motor: "assistente", natureza: "execucao", operacao: "cancelar", tipo: "cancelar" },
  lancar_rascunho: { motor: "assistente", natureza: "execucao", operacao: "lancar_rascunho", tipo: "lancar_rascunho" },
  descartar_rascunho: { motor: "assistente", natureza: "execucao", operacao: "descartar_rascunho", tipo: "descartar_rascunho" },
  costume: { motor: "assistente", natureza: "execucao", operacao: "costume", tipo: "costume" },
  instruir_cliente: { motor: "assistente", natureza: "execucao", operacao: "instruir_cliente", tipo: "instruir_cliente" },
  resolver_pendencia: { motor: "assistente", natureza: "execucao", operacao: "resolver_pendencia", tipo: "resolver_pendencia" },
  ensinar: { motor: "arion", natureza: "execucao", operacao: "ensinar", tipo: "ensinar" },
  ensinar_lugar: { motor: "arion", natureza: "execucao", operacao: "ensinar_lugar", tipo: "ensinar_lugar" },
  memoria_salvar: { motor: "assistente", natureza: "execucao", operacao: "memoria_salvar", tipo: "memoria_salvar" },
  memoria_corrigir: { motor: "assistente", natureza: "execucao", operacao: "memoria_corrigir", tipo: "memoria_corrigir" },
  memoria_remover: { motor: "assistente", natureza: "execucao", operacao: "memoria_remover", tipo: "memoria_remover" },
};

export type Roteada = { ok: true; rota: Rota } | { ok: false; codigo: "FERRAMENTA_DESCONHECIDA"; erro: string };

export function rotear(nomeDaFerramenta: string): Roteada {
  const rota = Object.hasOwn(ROTAS, nomeDaFerramenta) ? ROTAS[nomeDaFerramenta] : undefined;
  return rota ? { ok: true, rota } : { ok: false, codigo: "FERRAMENTA_DESCONHECIDA", erro: `ferramenta desconhecida: ${nomeDaFerramenta}` };
}

export type RotaUsada = { motor: Motor; natureza: Natureza };
const ORDEM_NATUREZA: Natureza[] = ["consulta", "preparacao", "execucao"];

/** Rotas distintas das ferramentas chamadas numa resposta (desconhecidas ignoradas). Ordem estável: consulta, preparação, execução. */
export function rotasUsadas(nomes: string[]): RotaUsada[] {
  const vistas: RotaUsada[] = [];
  for (const n of nomes) {
    const r = rotear(n);
    if (r.ok && !vistas.some((v) => v.motor === r.rota.motor && v.natureza === r.rota.natureza)) {
      vistas.push({ motor: r.rota.motor, natureza: r.rota.natureza });
    }
  }
  return vistas.sort((a, b) => ORDEM_NATUREZA.indexOf(a.natureza) - ORDEM_NATUREZA.indexOf(b.natureza));
}

/** Motor dono de uma proposta (vai em p_motor de rpc_assistente_propor). */
export function motorDoTipo(tipo: TipoDeProposta): Motor {
  return ROTAS_DE_EXECUCAO[tipo].motor;
}
