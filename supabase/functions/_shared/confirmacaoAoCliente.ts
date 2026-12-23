// supabase/functions/_shared/confirmacaoAoCliente.ts
//
// Confirmação ao cliente da reserva lançada pelo "Agendado ☑️" (issue #310) — regra
// PURA, sem rede. O cliente é quem mais sabe o que pediu: o bot devolve um resumo
// curto (sentido, dia, embarque, desembarque, quantidade) e pede para avisar se algo
// estiver diferente. Se faltou o endereço ou o dia da volta, pede na mesma mensagem.
// Nunca cita valor (preço é da tabela e a equipe confirma) e nunca usa o nome do
// perfil do WhatsApp: só o do cadastro.

import { horasMaisCedo } from "./feriados.ts";
import { nomeParaChamar } from "./nomeParaChamar.ts";

export type ReservaParaConfirmar = {
  tipo: "passagem" | "encomenda";
  direcao: "ida" | "volta";
  /** AAAA-MM-DD */
  data: string;
  pontoCodigo: string | null;
  pontoNome: string | null;
  bairro: string | null;
  detalhe: string | null;
  desembarque: string | null;
  quantidade: number;
  /** o que ficou para confirmar (extra_data.a_confirmar) */
  aConfirmar: string[];
  /** nome do passageiro quando a vaga é de OUTRA pessoa (marcada por quem conversa) */
  passageiro?: string | null;
  /** horário do embarque no ponto, "HH:MM" (issue #432); busca em casa = "a partir de" */
  horario?: string | null;
};

/**
 * Horário do ponto na data (issue #432): o `base_time` do ponto e, na segunda, a Ida sai
 * `ajuste.hours` mais cedo (settings.monday_adjustment) — os mesmos horários da Agenda.
 */
export function horarioDoEmbarque(
  baseTime: string | null | undefined,
  data: string,
  direcao: "ida" | "volta",
  ajuste: { active?: boolean; hours?: number } | null,
): string | null {
  const m = String(baseTime ?? "").match(/^(\d{2}):(\d{2})/);
  if (!m) return null;
  const menos = direcao === "ida" && ajuste?.active !== false ? horasMaisCedo(data, Number(ajuste?.hours ?? 1)) : 0;
  const h = (Number(m[1]) - menos + 24) % 24;
  return `${String(h).padStart(2, "0")}:${m[2]}`;
}

const SEMANA = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

const somar = (dia: string, n: number) => {
  const d = new Date(`${dia}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** "de hoje, quarta (11/11)", "de amanhã, quinta (12/11)", "de sexta (14/11)". */
export function rotuloDoDia(data: string, hoje: string): string {
  const semana = SEMANA[new Date(`${data}T12:00:00Z`).getUTCDay()];
  const ddmm = `${data.slice(8, 10)}/${data.slice(5, 7)}`;
  if (data === hoje) return `de hoje, ${semana} (${ddmm})`;
  if (data === somar(hoje, 1)) return `de amanhã, ${semana} (${ddmm})`;
  return `de ${semana} (${ddmm})`;
}

/** Tira as marcas internas do app ("Endereço a confirmar", "· confirmar com o cliente…"). */
function limpar(t: string | null | undefined): string {
  return String(t ?? "")
    .replace(/endereço a confirmar|bairro a confirmar/gi, "")
    .replace(/·?\s*confirmar com o cliente se a volta é no mesmo dia/gi, "")
    .replace(/\s*\(\s*\)/g, "") // "Avenida São Luís Rei de França ()" (issue #401)
    .replace(/\s*[·,;-]\s*$/g, "")
    .replace(/^\s*[·,;-]\s*/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

const semAcento = (t: string) => t.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
/** O texto já cita o termo (sem acento, maiúscula ou pontuação)? Evita "Rua X, Pirapemas, em Pirapemas". */
export const cita = (texto: string, termo: string) => !!termo && ` ${semAcento(texto).replace(/[^a-z0-9]+/g, " ")} `.includes(` ${semAcento(termo).replace(/[^a-z0-9]+/g, " ").trim()} `);

/**
 * Onde a van pega o cliente, nas palavras dele (issue #562): sem os nomes internos do app
 * ("Outros", "Buscar em Casa"). Vazio quando não há o que dizer.
 */
function embarque(r: ReservaParaConfirmar): string {
  const detalhe = limpar(r.detalhe);
  if (r.direcao === "volta") {
    const cidade = r.pontoNome ?? r.pontoCodigo ?? "";
    return !detalhe ? cidade : cita(detalhe, cidade) ? detalhe : `${detalhe}, em ${cidade}`;
  }
  if (r.pontoCodigo === "busca") {
    // "Cohatrac, Cohatrac rua 3" → o detalhe que já cita o bairro basta (e o bairro que já cita o detalhe também)
    const bairro = r.bairro ?? "";
    const onde = (bairro && detalhe && cita(detalhe, bairro) ? detalhe : bairro && detalhe && cita(bairro, detalhe) ? bairro : [bairro, detalhe].filter(Boolean).join(", "));
    return onde ? `em casa (${onde})` : "";
  }
  // "Outros" é categoria do app, não lugar; já o nome de cidade do caminho (Bacabeira…) é lugar
  if (r.pontoCodigo === "outro" && (!r.pontoNome || r.pontoNome === "Outros")) return detalhe;
  const nome = r.pontoNome ?? r.pontoCodigo ?? "";
  return detalhe && !cita(nome, detalhe) && !cita(detalhe, nome) ? `${nome} (${detalhe})` : detalhe && cita(detalhe, nome) ? detalhe : nome;
}

/** "05:40" → "5h40"; "12:00" → "12h". */
const hora = (hhmm: string) => {
  const [h, m] = hhmm.split(":");
  return `${Number(h)}h${m === "00" ? "" : m}`;
};

export function bloco(r: ReservaParaConfirmar, hoje: string): string[] {
  const sentido = r.direcao === "ida" ? "Ida" : "Volta";
  const dia = rotuloDoDia(r.data, hoje);
  const quem = r.passageiro ? `${r.passageiro}: ` : "";
  if (r.tipo === "encomenda") {
    const desce = limpar(r.desembarque);
    return [`${quem}Encomenda na *${sentido}* ${dia}${desce ? `, para ${desce}` : ""}`];
  }
  // passagem: não cita onde o passageiro desce (dono, 14/11 — issue #403)
  const de = embarque(r);
  return [
    `${quem}*${sentido}* ${dia}`,
    `Embarque: ${de || "a confirmar"}`,
    // o horário em destaque e sempre "a partir de": é janela, não hora marcada (dono, 30/11)
    ...(r.horario ? [`Horário: *a partir das ${hora(r.horario)}*`] : []),
    `${r.quantidade} ${r.quantidade === 1 ? "passagem" : "passagens"}`,
  ];
}

/** O nome de verdade para chamar ("Auristelia Coutinho" → "Auristelia"); sem nome, null (issue #535). */
export const primeiroNome = nomeParaChamar;

/**
 * A mensagem para o cliente, ou null se não há nada a confirmar. `nome` é o do
 * CADASTRO (nunca o do perfil do WhatsApp).
 */
export function mensagemDeConfirmacao(
  reservas: ReservaParaConfirmar[],
  ctx: { hoje: string; nome?: string | null; atualizacao?: boolean },
): string | null {
  if (!reservas.length) return null;
  const ordenadas = [...reservas].sort((a, b) =>
    a.data === b.data ? (a.direcao === b.direcao ? 0 : a.direcao === "ida" ? -1 : 1) : a.data < b.data ? -1 : 1
  );
  const nome = primeiroNome(ctx.nome);
  const so = ordenadas.length === 1;
  const encomenda = ordenadas.every((r) => r.tipo === "encomenda");
  const abertura = ctx.atualizacao
    // o revisor corrigiu algo (issue #339): o cliente vê como ficou
    ? `${nome ? `${nome}, a` : "A"}tualizei sua${so ? "" : "s"} reserva${so ? "" : "s"}. Ficou assim:`
    : encomenda
    ? `Prontinho${nome ? `, ${nome}` : ""}! ${so ? "Sua encomenda está registrada" : "Suas encomendas estão registradas"}:`
    : `Prontinho${nome ? `, ${nome}` : ""}! ${so ? "Sua vaga está reservada" : "Suas vagas estão reservadas"}:`;

  const pedidos: string[] = [];
  const faltaEndereco = ordenadas.some((r) => r.tipo === "passagem" && r.aConfirmar.includes("endereco"));
  const faltaDiaDaVolta = ordenadas.some((r) => r.direcao === "volta" && r.aConfirmar.includes("dia_da_volta"));
  if (faltaEndereco) pedidos.push("Me manda, por favor, o endereço onde a van te pega.");
  if (faltaDiaDaVolta) pedidos.push("A volta é no mesmo dia? Se for outro dia, me avisa qual.");
  if (ordenadas.some((r) => r.tipo === "encomenda")) pedidos.push("A equipe confirma com você o valor da encomenda.");

  return [
    abertura,
    "",
    ...ordenadas.flatMap((r, i) => [...(i ? [""] : []), ...bloco(r, ctx.hoje)]),
    ...(pedidos.length ? ["", ...pedidos] : []),
    "",
    ordenadas.some((r) => r.tipo === "passagem" && r.horario)
      ? "Fique pronto a partir desse horário. Se algo estiver diferente, é só responder aqui."
      : "Se algo estiver diferente, é só responder aqui.",
  ].join("\n");
}

type ViagemDoAviso = { direcao: string; data: string };
const trecho = (r: ViagemDoAviso) => `${r.direcao === "ida" ? "Ida" : "Volta"} de ${r.data.slice(8, 10)}/${r.data.slice(5, 7)}`;

/** Para quem pediu mais passagens na reserva marcada por outro telefone: sem dados da outra pessoa. */
export const mensagemDeSoma = (r: ViagemDoAviso, total: number) =>
  `Pronto! A reserva da ${trecho(r)} agora está com ${total} passagens. Se algo estiver diferente, é só responder aqui.`;

/**
 * O endereço de embarque virou OUTRO? Completar o que havia (rua, quadra, número) mantém tudo o que já
 * estava escrito e não gera mensagem; trocar, sim (dono, 07/12).
 */
export function enderecoTrocado(
  antes: { bairro?: string | null; embarque?: string | null },
  depois: { bairro?: string | null; embarque?: string | null },
): boolean {
  const palavras = (e: typeof antes) =>
    [e.bairro, e.embarque]
      .filter((v) => v && !/a confirmar/i.test(v))
      .join(" ")
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean);
  const novas = new Set(palavras({ bairro: depois.bairro ?? antes.bairro, embarque: depois.embarque ?? antes.embarque }));
  return palavras(antes).some((p) => !novas.has(p));
}
