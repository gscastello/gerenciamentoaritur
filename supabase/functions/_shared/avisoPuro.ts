// supabase/functions/_shared/avisoPuro.ts
//
// Aviso aos passageiros pelo WhatsApp (issue #432) — regras PURAS, sem rede.
// Dentro das 24 h da última mensagem do cliente vai o texto livre que a equipe escreveu; fora,
// só o modelo aprovado pela Meta (variáveis fixas: {{1}} nome, {{2}} dia, {{3}} ponto, {{4}} horário).
// Sem modelo configurado ou sem conversa no Chatwoot, o passageiro fica marcado para a equipe
// avisar pelo celular — nunca some calado.

import { nomeOuSaudacao } from "./nomeParaChamar.ts";
export type ModeloDoAviso = { nome: string; idioma: string; categoria: string };

/**
 * Tipos de aviso (issues #432 e #434), cada um com o seu modelo da Meta para fora das 24 h:
 *   horario     — lembrete do horário: {{1}} nome, {{2}} dia, {{3}} ponto, {{4}} horário
 *   confirmacao — "Sua passagem está confirmada pra amanhã?": {{1}} nome, {{2}} quando ("amanhã", "hoje")
 *   em_rota     — "Já estamos em rota buscando os passageiros…": {{1}} nome
 */
export const TIPOS_DE_AVISO = ["horario", "confirmacao", "em_rota"] as const;
export type TipoDeAviso = (typeof TIPOS_DE_AVISO)[number];
export const tipoValido = (v: unknown): TipoDeAviso =>
  (TIPOS_DE_AVISO as readonly string[]).includes(String(v)) ? (v as TipoDeAviso) : "horario";

export type ItemDoAviso = {
  reservation_id: string;
  texto: string;
  nome?: string | null;
  dia?: string | null;
  ponto?: string | null;
  horario?: string | null;
};

export type ComoEnviar =
  | { modo: "texto" }
  | { modo: "modelo"; corpo: Record<string, string> }
  | { modo: "nenhum"; status: "fora_da_janela" | "sem_conversa" };

/** Janela do WhatsApp: 24 h desde a última mensagem do CLIENTE (com 30 min de folga). */
export const JANELA_MS = 23.5 * 3600 * 1000;

/** O modelo salvo em settings.aviso_modelo, se estiver bem formado. */
export function modeloValido(v: unknown): ModeloDoAviso | null {
  const m = v as Partial<ModeloDoAviso> | null;
  const nome = String(m?.nome ?? "").trim();
  if (!/^[a-z0-9_]{3,512}$/.test(nome)) return null;
  const idioma = String(m?.idioma ?? "pt_BR").trim() || "pt_BR";
  const categoria = String(m?.categoria ?? "UTILITY").trim().toUpperCase() || "UTILITY";
  return { nome, idioma, categoria };
}

/** Como chamar o passageiro no aviso: o nome de verdade ou, sem ele, a saudação da hora (issue #535). */
export function primeiroNome(nome: string | null | undefined): string {
  return nomeOuSaudacao(nome);
}

/** Como mandar o aviso para um passageiro. */
export function comoEnviar(p: {
  temConversa: boolean;
  ultimaDoClienteEm: string | null;
  agora: Date;
  modelo: ModeloDoAviso | null;
  item: ItemDoAviso;
  tipo?: TipoDeAviso;
}): ComoEnviar {
  if (!p.temConversa) return { modo: "nenhum", status: "sem_conversa" };
  const ultima = p.ultimaDoClienteEm ? Date.parse(p.ultimaDoClienteEm) : Number.NaN;
  if (Number.isFinite(ultima) && p.agora.getTime() - ultima < JANELA_MS) return { modo: "texto" };
  // fora da janela: só o modelo do tipo, e só com as variáveis dele preenchidas
  const { nome, dia, ponto, horario } = p.item;
  // mensagens curtas do dono (15/11): confirmação só com o "quando"; em rota só com o nome
  if (p.tipo === "em_rota") {
    if (!p.modelo) return { modo: "nenhum", status: "fora_da_janela" };
    return { modo: "modelo", corpo: { "1": primeiroNome(nome) } };
  }
  if (p.tipo === "confirmacao") {
    if (!p.modelo || !dia) return { modo: "nenhum", status: "fora_da_janela" };
    return { modo: "modelo", corpo: { "1": primeiroNome(nome), "2": dia } };
  }
  if (!p.modelo || !dia || !ponto || !horario) return { modo: "nenhum", status: "fora_da_janela" };
  return { modo: "modelo", corpo: { "1": primeiroNome(nome), "2": dia, "3": ponto, "4": horario } };
}

/** O texto que fica no histórico quando vai o modelo (o mesmo que o passageiro lê). */
export function textoDoModelo(corpo: Record<string, string>, tipo: TipoDeAviso = "horario"): string {
  if (tipo === "confirmacao") {
    return `Olá, ${corpo["1"]}! Sua passagem com a AriTur está confirmada pra ${corpo["2"]}?`;
  }
  if (tipo === "em_rota") {
    return `Olá, ${corpo["1"]}! Já estamos em rota buscando os passageiros, aguarde no seu local de embarque que chegaremos em breve.`;
  }
  return `Olá, ${corpo["1"]}! Lembrete da sua viagem com a AriTur: ${corpo["2"]}, embarque em ${corpo["3"]} às ${corpo["4"]}. Qualquer dúvida, é só responder esta mensagem.`;
}

/** Itens válidos do pedido (até 80 por vez; texto entre 5 e 1000 letras; sem repetir reserva). */
export function itensValidos(bruto: unknown): ItemDoAviso[] {
  if (!Array.isArray(bruto)) return [];
  const vistos = new Set<string>();
  const out: ItemDoAviso[] = [];
  for (const b of bruto) {
    const id = String(b?.reservation_id ?? "");
    const texto = String(b?.texto ?? "").trim();
    if (!/^[0-9a-f-]{36}$/i.test(id) || vistos.has(id) || texto.length < 5 || texto.length > 1000) continue;
    vistos.add(id);
    const curto = (v: unknown) => {
      const s = String(v ?? "").trim();
      return s ? s.slice(0, 60) : null;
    };
    out.push({ reservation_id: id, texto, nome: curto(b?.nome), dia: curto(b?.dia), ponto: curto(b?.ponto), horario: curto(b?.horario) });
    if (out.length >= 80) break;
  }
  return out;
}

/**
 * Os modelos de cada tipo: settings.aviso_modelos = { horario: {...}, confirmacao: {...},
 * em_rota: {...} }; o antigo settings.aviso_modelo vale para o horário.
 */
export function modelosDosAvisos(modelos: unknown, antigo: unknown): Record<TipoDeAviso, ModeloDoAviso | null> {
  const m = (modelos ?? {}) as Record<string, unknown>;
  return {
    horario: modeloValido(m.horario) ?? modeloValido(antigo),
    confirmacao: modeloValido(m.confirmacao),
    em_rota: modeloValido(m.em_rota),
  };
}

const RE_NAO = / (nao|n|desisti|cancela|cancelar|cancele|desmarca|desmarcar|desmarque) /;
const RE_SIM = / (sim|s|confirmo|confirmar|confirma|confirmado|confirmada|ok|okay|vou|estarei|certo|com certeza|isso|blz|beleza|positivo) /;

/**
 * A resposta do passageiro ao "você confirma a viagem?" (issue #434): "sim" ou "nao" só quando
 * está claro (mensagem curta, sem pergunta); dúvida ou as duas coisas = null (a equipe lê).
 * "Sim, não precisa trocar nada" é sim.
 */
export function respostaDePresenca(texto: string | null | undefined): "sim" | "nao" | null {
  const bruto = String(texto ?? "");
  if (bruto.includes("?")) return null;
  const t = ` ${bruto.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim()} `;
  if (!t.trim() || t.trim().split(" ").length > 12) return null;
  const semRessalva = t.replace(/ nao (precisa|tem problema|ha problema|se preocupe)/g, " ");
  const nao = RE_NAO.test(semRessalva);
  // "não vou", "não posso": o verbo depois do não é parte do NÃO, não um sim
  const sim = RE_SIM.test(semRessalva.replace(/ (nao|n) [a-z]+/g, " "));
  if (nao && sim) return null;
  return nao ? "nao" : sim ? "sim" : null;
}

/** O insert do aviso bateu no índice único (164): o lembrete já foi registrado/enviado por outra rodada. */
export function jaRegistrado(erro: { code?: string } | null | undefined): boolean {
  return erro?.code === "23505";
}
