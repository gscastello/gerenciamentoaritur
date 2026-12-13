// Reserva irmã (issue #632, buraco 5). Puro: o leitor só vê a conversa de um telefone; aqui se confere o pedido lido
// contra o retrato das reservas do dia (já carregado por quem chama) antes de abrir pendência "sem reserva" ou criar.
import { variantesTelefone } from "./telefone.ts";

export type Direcao = "ida" | "volta";
export type PedidoLido = {
  telefone: string;
  nome?: string | null;
  data: string; // AAAA-MM-DD
  direcao: Direcao;
  // a direção veio do par "ida e volta" e não de palavra do cliente
  inferida?: boolean;
};
export type ReservaDoDia = {
  telefone: string;
  nome?: string | null;
  data: string;
  direcao: Direcao;
  status?: string | null; // "cancelada" não conta
  telefones_ligados?: string[]; // outros números da ficha
};
export type ResultadoIrma =
  | { decisao: "ja_existe" }
  | { decisao: "talvez_irma" } // equipe confere; nunca mostrar dados da outra reserva
  | { decisao: "nova" };

const mesmoNumero = (a: string, b: string): boolean => {
  const va = variantesTelefone(a);
  return variantesTelefone(b).some((v) => va.includes(v));
};
const nomeChave = (n?: string | null) =>
  (n ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim().replace(/\s+/g, " ");

export function reservaIrma(item: PedidoLido, reservasDoDia: ReservaDoDia[]): ResultadoIrma {
  const vivas = reservasDoDia.filter((r) => r.data === item.data && r.status !== "cancelada");
  const doNumero = vivas.filter((r) => mesmoNumero(r.telefone, item.telefone));
  if (doNumero.some((r) => r.direcao === item.direcao)) return { decisao: "ja_existe" };
  // Volta/Ida deduzida do par, com a outra perna já na agenda: não inventa a segunda reserva
  if (item.inferida && doNumero.length) return { decisao: "ja_existe" };
  const nome = nomeChave(item.nome);
  const outras = vivas.filter((r) => r.direcao === item.direcao && !mesmoNumero(r.telefone, item.telefone));
  const ligada = outras.some((r) => (r.telefones_ligados ?? []).some((t) => mesmoNumero(t, item.telefone)));
  // nome só vale com duas palavras: "Maria" sozinho repete demais
  const mesmoNome = nome.includes(" ") && outras.some((r) => nomeChave(r.nome) === nome);
  return ligada || mesmoNome ? { decisao: "talvez_irma" } : { decisao: "nova" };
}
