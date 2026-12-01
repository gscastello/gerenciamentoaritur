// supabase/functions/_shared/sentinelaPura.ts
//
// Sentinela de pedido sem reserva (issue #461) — regras PURAS, sem rede.
//
// A sentinela simula o Agendado numa conversa com pedido de vaga ("se a equipe marcasse agora, o
// que seria lançado?"). O que sair para uma viagem próxima, que ainda não saiu, e sem reserva é um
// passageiro que pode ficar para trás. Antes de avisar, confere a conversa: a equipe disse que está
// lotado, ou o cliente disse que era só consulta / desistiu? Então não é pedido vivo.

import { TAG_FINAL, temDataNoTexto } from "./grafia.ts";
import { ehMarcaDeAgendado, viagemDeHojeJaSaiu } from "./rascunhoPuro.ts";
import { normalizarTelefone, variantesTelefone } from "./telefone.ts";
import { datasEscritas, origemDoPedido, sentidoDoTrecho, sentidoEscrito } from "./pedidoDoCliente.ts";

/** Viagem lida pela simulação (formato de `simularAgendado().planejadas`). */
export type ViagemLida = {
  type?: string | null;
  trip_date?: string | null;
  direction?: string | null;
  quantity?: number | null;
  route_point_code?: string | null;
  pickup_neighborhood?: string | null;
};

export type PedidoSemReserva = { data: string; direcao: "ida" | "volta"; quantidade: number; tipo: string };

const somarDias = (dia: string, n: number) => {
  const d = new Date(`${dia}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** As viagens pedidas de hoje até `dias` adiante que ainda não saíram. */
export function pedidosSemReserva(
  planejadas: ViagemLida[],
  ctx: { hoje: string; horaAgora: string; dias?: number; falas?: { quem: string; texto: string }[] },
): PedidoSemReserva[] {
  const limite = somarDias(ctx.hoje, ctx.dias ?? 3);
  const out: PedidoSemReserva[] = [];
  // trecho com origem e destino ("de Miranda pra Pirapemas" = Ida) decide o sentido de UMA viagem (issue #545)
  const origem = ctx.falas ? origemDoPedido(ctx.falas) : null;
  const trecho = origem?.para ? sentidoDoTrecho(origem.de, origem.para) : null;
  const passagens = (planejadas ?? []).filter((p) => p.type !== "encomenda");
  const umaViagem = new Set(passagens.map((p) => `${p.trip_date}|${p.direction}`)).size === 1;
  for (const p of planejadas ?? []) {
    const data = String(p.trip_date ?? "");
    const lida = p.direction === "volta" ? "volta" : p.direction === "ida" ? "ida" : null;
    const direcao = trecho && umaViagem && p.type !== "encomenda" ? trecho : lida;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || !direcao) continue;
    if (data < ctx.hoje || data > limite) continue;
    if (data === ctx.hoje && viagemDeHojeJaSaiu(direcao, ctx.horaAgora)) continue;
    out.push({ data, direcao, quantidade: Math.max(1, Number(p.quantity ?? 1) || 1), tipo: p.type === "encomenda" ? "encomenda" : "passagem" });
  }
  return out;
}

/** Reserva já lançada (de `reservations`, com o telefone do cliente). */
export type ReservaExistente = { telefone: string | null; data: string; direcao: string; status: string };

/**
 * Tira os pedidos que já têm reserva não cancelada do MESMO telefone (com ou sem o nono dígito) para o
 * mesmo dia e sentido: lançada por outra conversa ou pela equipe, não é pedido sem reserva.
 */
export function semReservaDoMesmoTelefone(
  pedidos: PedidoSemReserva[],
  reservas: ReservaExistente[],
  telefone: string | null | undefined,
): PedidoSemReserva[] {
  const formas = new Set(variantesTelefone(telefone).filter(Boolean));
  if (!formas.size) return pedidos;
  const dele = (reservas ?? []).filter(
    (r) => r.status !== "cancelada" && variantesTelefone(r.telefone).some((v) => formas.has(v)),
  );
  return pedidos.filter((p) => !dele.some((r) => r.data === p.data && r.direcao === p.direcao));
}

const norm = (t: string) =>
  ` ${String(t ?? "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim()} `;

const RE_PEDIDO_DE_VAGA = / (vagas?|passage[mn]s?|reserv\w*|agend\w*|guard\w*|marc\w*|viaj\w*|ir) /;
const RE_LOTADO = / (nao temos (mais )?vaga|nao tem (mais )?vaga|sem vaga|lotad[oa]|saiu lotad|ja esta lotad|nao ha (mais )?vaga|so (na|no|pra|para) (segunda|terca|quarta|quinta|sexta|sabado|domingo)) /;
const RE_SO_CONSULTA = / (era so (pra|para) (confirmar|saber|perguntar)|so (pra|para) (saber|confirmar)|so perguntando|so uma pergunta|desisti|nao vou mais|nao vou poder|vou nao|deixa (pra|para) (la|outra|depois)|cancela|cancelar|desmarca) /;

/**
 * A conversa já encerrou o pedido? Olha só o que veio DEPOIS do último pedido do cliente: a equipe
 * disse que está lotado, ou o cliente disse que era só consulta / desistiu. Devolve o motivo ou null.
 */
export function pedidoEncerrado(falas: { quem: string; texto: string; em: string }[]): string | null {
  const ordenadas = [...(falas ?? [])].sort((a, b) => Date.parse(a.em) - Date.parse(b.em));
  // a partir da última fala do cliente que pede algo (ou da primeira, se nenhuma "pede")
  let inicio = 0;
  ordenadas.forEach((f, i) => {
    // palavra inteira OU começo de palavra ("passagens", "agendadas", "marcar"): antes só a exata valia e
    // o pedido novo depois de um "lotado" passava batido (issue #482)
    if (f.quem === "cliente" && RE_PEDIDO_DE_VAGA.test(norm(f.texto))) inicio = i;
  });
  for (const f of ordenadas.slice(inicio)) {
    const t = norm(f.texto);
    if (f.quem === "equipe" && RE_LOTADO.test(t)) return "a equipe disse que não há vaga";
    if (f.quem === "cliente" && RE_SO_CONSULTA.test(t)) return "o cliente disse que era só consulta ou desistiu";
  }
  return null;
}

const SEMANA = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
function quando(data: string, hoje: string): string {
  const ddmm = `${data.slice(8, 10)}/${data.slice(5, 7)}`;
  if (data === hoje) return `hoje (${ddmm})`;
  if (data === somarDias(hoje, 1)) return `amanhã (${ddmm})`;
  return `${SEMANA[new Date(`${data}T12:00:00Z`).getUTCDay()]} (${ddmm})`;
}

/** "Ida de amanhã (19/11), 2 passagens; Volta de sexta (21/11)". */
export function resumoDosPedidos(pedidos: PedidoSemReserva[], hoje: string): string {
  return pedidos
    .map((p) => {
      const o = p.tipo === "encomenda" ? "Encomenda" : p.direcao === "ida" ? "Ida" : "Volta";
      const q = p.tipo !== "encomenda" && p.quantidade > 1 ? `, ${p.quantidade} passagens` : "";
      return `${o} de ${quando(p.data, hoje)}${q}`;
    })
    .join("; ");
}

/**
 * Nota privada no Chatwoot: só a equipe vê. Sem "agendado" nem ☑️/✅ (a nota não pode virar marca).
 */
export function notaDaSentinela(pedidos: PedidoSemReserva[], hoje: string, semDia: string | null = null): string {
  if (!pedidos.length && semDia) {
    return [
      "⚠️ PEDIDO SEM RESERVA: o cliente pediu para reservar e o dia (ou o sentido) não ficou claro.",
      `"${semDia}"`,
      "Pergunte o dia ao cliente e lance pela Agenda.",
    ].join("\n");
  }
  return [
    "⚠️ PEDIDO SEM RESERVA: o cliente pediu e ainda não está na Agenda.",
    resumoDosPedidos(pedidos, hoje) + ".",
    "Lance pela Agenda, ou responda o cliente se não houver vaga.",
  ].join("\n");
}

const RE_PEDIU_RESERVA =
  / (deix[ae] (ja )?(agendad[oa]|marcad[oa]|reservad[oa]|uma vaga|minha vaga|a vaga|uma passagem)|marc[ae] (pra|para|uma|minha|a)|reserv[ae] (pra|para|uma|minha)|guard[ae] (uma|minha|a) vaga|agend[ae] (pra|para|uma|minha|a)|(quero|queria|gostaria de) (uma passagem|uma vaga|reservar|agendar|marcar)|vou querer (uma|a|duas|dois|\d+)|(tava|estava|to|estou) querendo (uma|a|duas|\d+) (vagas?|passage\w*)|marc[ae] (\d+|duas|dois|tres) (vagas?|passage\w*|lugar\w*)|guard[ae] (um|meu|o) lugar|deix[ae] (uma|duas|\d+) (pra|para)|(marcar|reservar|agendar) (uma|duas|\d+|minha|a) (vagas?|passage\w*)|(duas|\d+) reservas|confirmar (minha|a) (vaga|passagem|reserva)|vou (te |lhe )?(esperar|aguardar)) /;
// o cliente confirma sem pergunta: "confirmado", "pode marcar" (simulação 29/11)
const RE_CONFIRMOU = / (confirmad[oa]|confirmo|pode confirmar|confirma sim|pode marcar|pode reservar|pode agendar) /;
// "é no Cohatrac", "fica na Cohab": resposta à pergunta da equipe sobre onde embarca
const RE_E_NO_LUGAR = /^ (e |fica |sera |seria |ali )?(no|na|em) [a-z]/;
// "Buscar na Aurora, certo?" → "Sim": o cliente confirmou o embarque que a equipe repetiu
const RE_EQUIPE_REPETIU_EMBARQUE = / (buscar|busca|saida|saindo|embarc\w*|retorno|rodoviaria) /;
const RE_SIM_CURTO = /^ (sim|isso|isso mesmo|isso ai|ok|certo|exato|correto|pode ser|positivo)( \w+)? $/;
// pedido que vale mesmo em forma de pergunta: "tem uma vaguinha pra mim?", "marca mais duas?" (issue #556)
const RE_PEDIU_MESMO_PERGUNTANDO =
  / (vaguinhas?|marc[ae] mais (uma|duas|dois|tres|\d+)|(queria|gostaria) que (o senhor|a senhora|voce|vc|vcs) (reserv|deix|marc)\w*) /;
// pedido só quando não é pergunta: "preciso ir amanhã", "volto com vocês", "são 2 passagens" (issue #556)
const RE_PEDIU_SEM_PERGUNTA =
  / ((quero|queria|preciso|precisava|(to|tou|estou|tava|estava) precisando) (de )?(ir|voltar|viajar)|(vou|volto|vamos|voltamos) com (voces|vcs|vc)|(to|tou|estou) indo (pra|para|pro)|sao (\d+|duas|dois|tres|quatro|cinco) passage\w*) /;
const RE_PASSAGEM_POR_FAVOR = / passage\w* .*por favor /;
const RE_PERGUNTA_DE_PRECO_OU_HORA = / (qual|quanto|quantos|valor|preco|horario|hora|horas|que horas) /;
// a equipe pede o endereço sem "?": "Qual o endereço pra lhe buscar" (issue #556)
const RE_EQUIPE_PEDE_ENDERECO = / (qual (o |seu )?endereco|(pra|para) (lhe|te) buscar|pode buscar|saindo d(a|e) onde) /;
// resposta que não dá o lugar: "ok", "obrigado", "vou ver", "depois", "não sei"
const RE_SO_RECADO =
  /^ ((ok|okay|sim|ta|blz|beleza|certo|tudo bem|ta bom|ta certo|entendi|aham|hum|oi|ola|valeu|obrigad\w*|bom dia|boa tarde|boa noite|kk\w*) ?)+ $/;
const RE_DUVIDA = / (vou ver|depois|nao|talvez|vejo|aviso|te falo|lhe falo|desist\w*|cancel\w*) /;
// a equipe resume a reserva sem perguntar: "2 passagens pra amanhã", "vamos buscar na Aurora"
const RE_EQUIPE_RESUMIU = / ((\d+|uma|duas|dois|tres) passage\w*|passagem (pra|para|de)) /;
const RE_CONCORDOU = /^ (sim|isso|isso mesmo|isso ai|correto|exato|positivo|certinho)( \w+)? $/;
// formulário preenchido: "Data da viagem: … Local de embarque: …"
const RE_FORMULARIO = / data da viagem /;
const RE_FORMULARIO_LOCAL = / (local|embarque) /;

// fala que tinha "?" (de verdade ou "viu?"): só lugar com nome de logradouro conta — "casa", "número", "frente",
// "posto" soltos num áudio longo eram conversa, não embarque (medição de 29/11 nas conversas sem reserva)
const RE_ONDE_EMBARCA_FORTE = / (rua|av|avenida|travessa|tv|praca|povoado|bairro|condominio|residencial|quadra|bloco) /;
const semLink = (texto: string) => String(texto ?? "").replace(/https?:\/\/\S+/g, " ");
/** Tira links e as tags de fim ("viu?", "tá?", "tá bom?") que não fazem da fala uma pergunta. */
const semTagFinal = (texto: string) => semLink(texto).replace(TAG_FINAL, "$1.").replace(/(^|[\s,.!])t[aá] bom\s*\?+/gi, "$1.");
/** As orações da fala que não são pergunta, juntas (a fala sem "?" volta inteira). */
const oracoesSemPergunta = (texto: string) =>
  (semTagFinal(texto).match(/[^.!?\n]+[.!?\n]*/g) ?? []).filter((o) => !o.includes("?")).join(" . ");

/**
 * Pedido de reserva com todas as letras DEPOIS do último "Agendado ☑️" (issue #461): "deixa
 * agendada já a volta pra mim", "marca uma vaga". Quando a simulação não achou o dia (ou o sentido),
 * é a equipe que pergunta — mas o pedido não pode morrer no "Ok". Pergunta ("tem passagem?") não
 * conta. Devolve o trecho do cliente, ou null.
 */
export function pedidoDeReservaSemDia(falas: { quem: string; texto: string; em: string }[]): string | null {
  const ordenadas = [...(falas ?? [])].sort((a, b) => Date.parse(a.em) - Date.parse(b.em));
  let inicio = 0;
  ordenadas.forEach((f, i) => {
    if (f.quem === "equipe" && ehMarcaDeAgendado(f.texto)) inicio = i + 1;
  });
  for (const f of ordenadas.slice(inicio)) {
    if (f.quem === "cliente" && RE_PEDIU_RESERVA.test(norm(f.texto))) return String(f.texto).replace(/\s+/g, " ").trim().slice(0, 160);
  }
  return null;
}

const RE_ONDE_EMBARCA =
  / (rua|av|avenida|travessa|tv|estrada|rodovia|praca|povoado|bairro|casa|condominio|residencial|perto|proximo|prox|frente|esquina|numero|quadra|bloco|apartamento|rodoviaria|retorno|posto|aguardo|espero|estarei|saio|r \w+( \w+){0,4} \d+) /;

/**
 * O pedido é de verdade (issue #467)? A equipe marcou "Agendado ☑️", ou o cliente pediu para
 * reservar com todas as letras ("deixa agendada", "marca uma vaga") ou escreveu onde embarca sem
 * ser em forma de pergunta ("aqui na rua da torre, casa azul"). Pergunta solta ("tem vaga amanhã?
 * qual o valor?") não é pedido: a sentinela não avisa.
 */
export function clienteConcretizou(falas: { quem: string; texto: string; em: string }[]): boolean {
  // Só é chamada quando a simulação achou viagem SEM reserva: a equipe ter marcado "Agendado ☑️" já
  // é o pedido confirmado (o Agendado que não lançou — issue #469). Por isso não corta na marca.
  const ordenadas = [...(falas ?? [])].sort((a, b) => Date.parse(a.em) - Date.parse(b.em));
  const doCliente = ordenadas.filter((f) => f.quem === "cliente");
  return ordenadas.some((f, i) => {
    if (f.quem === "equipe") return ehMarcaDeAgendado(f.texto);
    if (f.quem !== "cliente") return false;
    const t = norm(semLink(f.texto));
    if (RE_PEDIU_RESERVA.test(t) || RE_PEDIU_MESMO_PERGUNTANDO.test(t)) return true;
    const tinhaInterrogacao = semLink(f.texto).includes("?");
    const anterior = ordenadas[i - 1];
    const tAnterior = anterior?.quem === "equipe" ? norm(anterior.texto) : "";
    const pediuEndereco = RE_EQUIPE_PEDE_ENDERECO.test(tAnterior);
    // numa fala com pergunta de verdade, só as orações que não são pergunta podem dar o embarque
    if (semTagFinal(f.texto).includes("?")) {
      const resto = norm(oracoesSemPergunta(f.texto));
      return RE_ONDE_EMBARCA_FORTE.test(resto) && !RE_PERGUNTA_DE_PRECO_OU_HORA.test(resto) && !parteDeUmaPergunta(f, doCliente);
    }
    // "quero ir", "precisava voltar" só com o dia na mesma fala ("quero ir pra Miranda" é consulta)
    if (RE_PEDIU_SEM_PERGUNTA.test(t) && temDataNoTexto(f.texto)) return true;
    if (RE_PASSAGEM_POR_FAVOR.test(t) && !RE_PERGUNTA_DE_PRECO_OU_HORA.test(t)) return true;
    if (RE_CONFIRMOU.test(t)) return true;
    if (RE_FORMULARIO.test(t) && RE_FORMULARIO_LOCAL.test(t)) return true;
    if (anterior?.quem === "equipe" && anterior.texto.includes("?") && RE_E_NO_LUGAR.test(t)) return true;
    // resposta à pergunta do endereço (com ou sem "?"): um lugar ou um nome curto, sem dúvida nem preço/horário
    if (pediuEndereco) {
      const palavras = t.trim().split(" ").filter(Boolean).length;
      const curto = palavras > 0 && palavras <= 6 && !RE_SO_RECADO.test(t) && !RE_DUVIDA.test(t) && !RE_PERGUNTA_DE_PRECO_OU_HORA.test(t);
      if (curto || (RE_ONDE_EMBARCA.test(t) && !RE_PERGUNTA_DE_PRECO_OU_HORA.test(t) && !RE_DUVIDA.test(t))) return true;
    }
    // a equipe repetiu o embarque ou resumiu as passagens e o cliente concordou (não vale na pergunta do endereço)
    if (tAnterior && !pediuEndereco) {
      const perguntou = anterior.texto.includes("?") || / certo $/.test(tAnterior);
      if (perguntou && RE_EQUIPE_REPETIU_EMBARQUE.test(tAnterior) && RE_SIM_CURTO.test(t)) return true;
      if ((RE_EQUIPE_REPETIU_EMBARQUE.test(tAnterior) || RE_EQUIPE_RESUMIU.test(tAnterior)) && RE_CONCORDOU.test(t)) return true;
    }
    // fala com link é conteúdo encaminhado (vídeo, corrente), não o lugar do embarque
    if (/https?:\/\//.test(f.texto)) return false;
    return (tinhaInterrogacao ? RE_ONDE_EMBARCA_FORTE : RE_ONDE_EMBARCA).test(t) && !parteDeUmaPergunta(f, doCliente);
  });
}

/**
 * Mesmo sem "concretizar", o cliente escreveu um dia (fora de pergunta) e o sentido (simulação 29/11: 50
 * pedidos reais "só pergunta" se perdiam calados): a sentinela lê e abre a pendência "Pedido sem reserva".
 * O bot sozinho continua não lançando (só com clienteConcretizou).
 */
export function pedidoComDiaESentido(falas: { quem: string; texto: string; em: string }[]): boolean {
  const doCliente = (falas ?? []).filter((f) => f.quem === "cliente");
  const comDia = doCliente.filter((f) => !String(f.texto).includes("?") && datasEscritas([f]).length);
  return comDia.length > 0 && !!sentidoEscrito(doCliente.map((f) => f.texto));
}

// "quanto é pra me deixar nesse endereço", "qual o valor até esse endereço"
const RE_PERGUNTA_DE_PRECO = / (quanto|valor|preco) .*(endereco|deixar|deixa|ate) /;

/**
 * O endereço veio picado numa pergunta (issue #472)? "Quanto é pra me deixar nesse endereço" /
 * "Rua X, bairro Y" / "?": a mensagem vizinha do cliente (até 2 min) é só "?" ou pergunta o preço
 * daquele endereço. Endereço depois de "tem vaga? quanto é?" continua contando como pedido.
 */
function parteDeUmaPergunta(f: { texto: string; em: string }, doCliente: { texto: string; em: string }[]): boolean {
  const i = doCliente.indexOf(f as (typeof doCliente)[number]);
  const vizinhas = [doCliente[i - 1], doCliente[i + 1]].filter(
    (v) => v && Math.abs(Date.parse(v.em) - Date.parse(f.em)) <= 2 * 60 * 1000,
  );
  return vizinhas.some((v) => /^\s*\?+\s*$/.test(v.texto) || RE_PERGUNTA_DE_PRECO.test(norm(v.texto)));
}

/**
 * O bot pode lançar sozinho o pedido sem "Agendado ☑️" (issue #554)? Só quando o pedido está parado há
 * `esperaMin` minutos, a conversa não espera o cliente, nenhuma viagem pedida já saiu, não há encomenda
 * (§10: sempre humano) e o cliente não tem NENHUMA reserva (inclusive cancelada) criada depois do início do
 * pedido — o que a equipe lançou ou cancelou não é refeito pelo bot.
 */
export function deveReservarSozinho(p: {
  agora: Date;
  falas: { quem: string; texto: string; em: string }[];
  esperaMin: number;
  pedidos: PedidoSemReserva[];
  /** criada em (ISO) de cada reserva do mesmo telefone, de qualquer status */
  reservasCriadasEm: string[];
  aguardaCliente: boolean;
  hoje: string;
  horaAgora: string;
}): { ok: true } | { ok: false; motivo: string } {
  if (!p.pedidos.length) return { ok: false, motivo: "sem_pedido" };
  if (p.pedidos.some((x) => x.tipo === "encomenda")) return { ok: false, motivo: "encomenda" };
  if (p.pedidos.some((x) => x.data < p.hoje || (x.data === p.hoje && viagemDeHojeJaSaiu(x.direcao, p.horaAgora)))) {
    return { ok: false, motivo: "viagem_saiu" };
  }
  if (p.aguardaCliente) return { ok: false, motivo: "aguarda_cliente" };
  const tempos = p.falas.map((f) => Date.parse(f.em)).filter(Number.isFinite);
  if (!tempos.length || p.agora.getTime() - Math.max(...tempos) < Math.max(0, p.esperaMin) * 60_000) return { ok: false, motivo: "recente" };
  // o pedido atual começa na primeira fala do cliente depois do último "Agendado ☑️" da equipe
  const marca = p.falas.reduce((m, f) => (f.quem === "equipe" && ehMarcaDeAgendado(f.texto) ? Math.max(m, Date.parse(f.em)) : m), -Infinity);
  const doPedido = p.falas.filter((f) => f.quem === "cliente" && Date.parse(f.em) > marca).map((f) => Date.parse(f.em));
  if (!doPedido.length) return { ok: false, motivo: "sem_pedido" };
  const inicio = Math.min(...doPedido);
  if (p.reservasCriadasEm.some((c) => Date.parse(c) >= inicio)) return { ok: false, motivo: "reserva_depois_do_pedido" };
  return { ok: true };
}

// o nome logo depois disto é de quem viaja, não do dono do telefone: "pra minha mãe Ana", "passagem da Ana" (issue #583)
const RE_NOME_DE_OUTRA_PESSOA =
  / (?:(?:pra|para|pro|pros|pras)(?: (?:a|o|as|os|minha|meu|minhas|meus|nossa|nosso|sua|seu))?|(?:passage[mn]s?|vagas?|reservas?|lugar(?:es)?) (?:da|do|de)|(?:mae|pai|filh[oa]s?|espos[oa]|marido|mulher|irma[o]?s?|ti[oa]s?|avo|vovo|sobrinh[oa]s?|net[oa]s?|prim[oa]s?|cunhad[oa]s?|sogr[oa]s?|genro|nora|amig[oa]s?|colega|patra[o]|patroa|comadre|compadre|menin[oa]s?))$/;

/** O cliente escreveu o nome na conversa, como dele (o dono do telefone)? Senão o bot cadastra sem nome (nunca o
 * perfil do WhatsApp, o "Bom dia, Maria" da equipe nem o "pra minha mãe Maria", que são de outra pessoa — #583). */
export function nomeEscritoNaConversa(nome: string | null | undefined, mensagens: { quem?: string; texto: string }[]): boolean {
  const n = norm(String(nome ?? "")).trim();
  if (n.length < 2) return false;
  return mensagens.some((m) => {
    if (m.quem !== "cliente") return false;
    const partes = norm(m.texto).split(` ${n} `);
    // basta uma vez em que o nome não vem logo depois de "pra/pro…", "minha mãe…" ou "passagem da…"
    return partes.slice(0, -1).some((antes) => !RE_NOME_DE_OUTRA_PESSOA.test(` ${antes.trim()}`));
  });
}

/** Rascunho com telefone de outra pessoa: o bot sozinho não lança (a equipe confirma). */
export function rascunhoDeOutraPessoa(foneDoRascunho: string | null | undefined, foneDaConversa: string): boolean {
  const fone = normalizarTelefone(foneDoRascunho);
  return !!fone && !variantesTelefone(foneDaConversa).includes(fone);
}

/** Chave "<data>|<direcao>" do pedido que a sentinela simulou. */
export const chaveDoPedido = (data: string, direcao: string) => `${data}|${direcao}`;

/** O bot só lança o que a simulação da sentinela pediu: leitura que mudou vira pendência. */
export function rascunhoForaDoPedido(permitidas: Set<string> | undefined, data: string, direcao: string): boolean {
  return !!permitidas && !permitidas.has(chaveDoPedido(data, direcao));
}

/** Nota privada no Chatwoot depois de uma ação do bot (só a equipe vê). */
export function notaDoBot(acao: "lançou" | "alterou" | "cancelou", resumo: string): string {
  return `🤖 Bot ${acao}: ${resumo} — para desfazer, mude na Agenda.`;
}
