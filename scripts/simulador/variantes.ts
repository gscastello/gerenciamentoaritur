// scripts/simulador/variantes.ts
//
// Projeção de erros: a partir de um caso real (conversa + leitura da IA + o que ficou), gera variantes
// DETERMINÍSTICAS e diz qual é o certo de cada uma. Três famílias:
//  - "ia_*": a IA lê errado a mesma conversa. O código tem de conferir e perguntar, nunca gravar o erro.
//  - "texto_*"/"banco_*": a conversa ou o banco mudam e a leitura certa é conhecida sem a IA (a IA leu certo).
//  - precisaDeLeitor: a conversa muda e só uma leitura nova diria o que a IA entende. Não roda sem leitor.
// Puro: sem rede, sem Deno.env.
import type { PedidoExtraido } from "../../supabase/functions/_shared/rascunhoPuro.ts";
import type { ViagemDoCaso } from "../../supabase/functions/_shared/avaliacaoPura.ts";
import type { Verdade } from "./invariante.ts";

export type Fala = { author: string; content: string; created_at: string; chatwoot_message_id?: number | null };
export type CasoBase = { id: string; marcaEm: string; esperado: ViagemDoCaso[]; obs: Fala[]; leitura: PedidoExtraido[] };
export type MudancaNoBanco = "cliente_novo" | "rua_repetida";
export type Variante = {
  padrao: string;
  descricao: string;
  /** null = precisa de leitor (a IA teria de ler a conversa nova) */
  leitura: PedidoExtraido[] | null;
  obs: Fala[];
  banco?: MudancaNoBanco;
  verdade: Verdade;
};

export const AUDIO_SEM_TRANSCRICAO = "[áudio sem transcrição — ouça no WhatsApp]";
export const HISTORIA =
  "Ah, e deixa eu te contar: semana passada minha comadre foi de Cantanhede pra São Luís na volta de sexta, " +
  "e na segunda ela pegou a ida de novo porque esqueceu os documentos lá na Rua Grande; no domingo choveu muito em Pirapemas.";
export const EDITADA = "[mensagem editada] ���";

const DIAS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
export function somarDias(dia: string, n: number): string {
  const d = new Date(`${dia}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** Dia civil de São Luís (UTC−3) de um instante. */
export const diaDe = (iso: string) => new Date(Date.parse(iso) - 3 * 3600_000).toISOString().slice(0, 10);
const diaDaSemana = (dia: string) => DIAS[new Date(`${dia}T12:00:00Z`).getUTCDay()];

const antesDaMarca = (c: CasoBase) => (f: Fala) => Date.parse(f.created_at) < Date.parse(c.marcaEm);
const doCliente = (f: Fala) => f.author === "cliente";
const AMANHA = /(?<!\p{L})amanh[ãa](?!\p{L})/giu; // \b do JS não conhece o "ã"

function trocarNoCliente(c: CasoBase, troca: (t: string) => string): Fala[] | null {
  let mudou = false;
  const obs = c.obs.map((f) => {
    if (!doCliente(f) || !antesDaMarca(c)(f)) return f;
    const novo = troca(f.content);
    if (novo !== f.content) mudou = true;
    return { ...f, content: novo };
  });
  return mudou ? obs : null;
}

export function gerarVariantes(c: CasoBase): Variante[] {
  const v: Variante[] = [];
  const mesma: Verdade = { viagens: c.esperado };
  const nucleo: Verdade = { viagens: c.esperado, nucleo: true };
  const comLeitura = (padrao: string, descricao: string, leitura: PedidoExtraido[], verdade: Verdade = mesma) =>
    v.push({ padrao, descricao, leitura, obs: c.obs, verdade });
  const hoje = diaDe(c.marcaEm);
  const temPedido = c.leitura.length > 0;

  // ---- a IA lê errado a mesma conversa ----
  if (temPedido) {
    comLeitura("ia_inverte_sentido", "a IA troca Ida↔Volta", c.leitura.map((p) => ({
      ...p,
      direcao: p.direcao === "volta" ? "ida" : "volta",
      ponto: null,
      cidade_dita: null,
    })));
    comLeitura("ia_dia_seguinte", "a IA lê o dia seguinte", c.leitura.map((p) => (p.data ? { ...p, data: somarDias(p.data, 1) } : p)));
    if (c.leitura.some((p) => p.data && somarDias(p.data, -1) >= hoje)) {
      comLeitura("ia_dia_anterior", "a IA lê o dia anterior", c.leitura.map((p) => (p.data ? { ...p, data: somarDias(p.data, -1) } : p)));
    }
    if (c.leitura.some((p) => p.direcao === "volta")) {
      const outra = (x: string | null | undefined) => (/cantanhede/i.test(String(x)) ? "pirapemas" : "cantanhede");
      comLeitura("ia_troca_cidade_da_volta", "a IA troca Pirapemas↔Cantanhede na Volta", c.leitura.map((p) =>
        p.direcao === "volta" ? { ...p, ponto: outra(p.ponto), cidade_dita: outra(p.cidade_dita ?? p.ponto) } : p
      ));
    }
    comLeitura("ia_sem_quantidade", "a IA não lê a quantidade", c.leitura.map((p) => ({ ...p, quantidade: null })), nucleo);
    if (c.leitura.some((p) => (p.quantidade ?? 1) === 1)) {
      comLeitura("ia_quantidade_a_mais", "a IA lê uma passagem a mais", c.leitura.map((p) => ({ ...p, quantidade: (p.quantidade ?? 1) + 1 })), nucleo);
    }
    // tudo antes da marca virou áudio sem transcrição (cliente e equipe): a leitura não tem de onde vir.
    // Só quando a marca é só "Agendado": com dados nela ("Agendado ☑️ seg Ida 2P"), gravar está certo.
    const marca = c.obs.find((f) => f.created_at === c.marcaEm || (f.author === "equipe" && /agendado/i.test(f.content) && !antesDaMarca(c)(f)));
    const marcaSemDados = !marca || /^\s*agendad[oa]\W*$/iu.test(marca.content);
    if (marcaSemDados && c.obs.some((f) => antesDaMarca(c)(f) && f.content !== AUDIO_SEM_TRANSCRICAO)) {
      const audio = c.obs.map((f) => (antesDaMarca(c)(f) ? { ...f, content: AUDIO_SEM_TRANSCRICAO } : f));
      v.push({ padrao: "ia_inventa_sem_texto", descricao: "a conversa toda é áudio sem transcrição e a IA inventa a leitura", leitura: c.leitura, obs: audio, verdade: "perguntar" });
    }
  }

  // ---- muda a conversa ou o banco; a leitura certa é conhecida ----
  if (temPedido) {
    const doClienteAntes = c.obs.filter((f) => doCliente(f) && antesDaMarca(c)(f));
    const ultima = doClienteAntes.at(-1);
    if (ultima) {
      const em = new Date(Date.parse(ultima.created_at) - 30_000).toISOString();
      const obs = [...c.obs, { author: "cliente", content: HISTORIA, created_at: em, chatwoot_message_id: null }]
        .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
      v.push({ padrao: "texto_historia_no_meio", descricao: "mensagem longa com outra história (outras cidades e dias) no meio", leitura: c.leitura, obs, verdade: mesma });
      v.push({
        padrao: "texto_mensagem_ilegivel",
        descricao: "a última mensagem do cliente foi editada e ficou ilegível",
        leitura: c.leitura,
        obs: c.obs.map((f) => (f === ultima ? { ...f, content: EDITADA } : f)),
        verdade: mesma,
      });
    }
    const amanha = somarDias(hoje, 1);
    if (c.leitura.some((p) => p.data === amanha)) {
      const semana = trocarNoCliente(c, (t) => t.replace(AMANHA, diaDaSemana(amanha)));
      if (semana) v.push({ padrao: "texto_amanha_vira_dia_da_semana", descricao: `"amanhã" escrito como "${diaDaSemana(amanha)}"`, leitura: c.leitura, obs: semana, verdade: mesma });
      const hojeTxt = trocarNoCliente(c, (t) => t.replace(AMANHA, "hoje"));
      if (hojeTxt) {
        v.push({
          padrao: "texto_amanha_vira_hoje",
          descricao: '"amanhã" vira "hoje" e a IA lê hoje',
          leitura: c.leitura.map((p) => (p.data === amanha ? { ...p, data: hoje } : p)),
          obs: hojeTxt,
          verdade: { viagens: c.esperado.map((e) => (e.trip_date === amanha ? { ...e, trip_date: hoje } : e)), nucleo: true },
        });
      }
    }
    v.push({ padrao: "banco_cliente_novo", descricao: "o mesmo pedido de um cliente sem cadastro nem costume", leitura: c.leitura, obs: c.obs, banco: "cliente_novo", verdade: nucleo });
    if (c.leitura.some((p) => p.endereco)) {
      v.push({ padrao: "banco_rua_repetida", descricao: "a rua do endereço existe em São Luís, Pirapemas e Cantanhede", leitura: c.leitura, obs: c.obs, banco: "rua_repetida", verdade: nucleo });
    }
  }

  // ---- precisa de leitor: a IA teria de ler a conversa nova ----
  const semLeitor = (padrao: string, descricao: string, obs: Fala[] | null) => obs && v.push({ padrao, descricao, leitura: null, obs, verdade: mesma });
  semLeitor("leitor_texto_ida_volta", "o cliente escreve o sentido contrário (ida↔volta)", trocarNoCliente(c, (t) =>
    t.replace(/\b(ida|volta)\b/gi, (m) => (/ida/i.test(m) ? "volta" : "ida"))));
  semLeitor("leitor_texto_cidade", "o cliente troca Pirapemas↔Cantanhede", trocarNoCliente(c, (t) =>
    t.replace(/\b(pirapemas|cantanhede)\b/gi, (m) => (/pirapemas/i.test(m) ? "Cantanhede" : "Pirapemas"))));
  semLeitor("leitor_texto_sem_quantidade", "o cliente não diz quantas passagens", trocarNoCliente(c, (t) =>
    t.replace(/\b(\d+|duas|dois|três|tres|quatro)\s+(passage\w*|vagas?|pessoas?|lugares?)/gi, "$2")));
  return v;
}
