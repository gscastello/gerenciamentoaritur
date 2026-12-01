// supabase/functions/_shared/pedidoDoCliente.ts
//
// O que o CLIENTE escreveu sobre a reserva (issue #303) — regras PURAS, sem rede.
// A IA lê a conversa e preenche a ficha do pedido; aqui o código relê TODAS as
// mensagens do cliente e confere cada informação que a reserva precisa: sentido,
// dia, quantidade, ponto de embarque, bairro e cidade da Volta.
//   - Campo que a IA deixou vazio e o cliente escreveu (uma resposta só): completa.
//   - Campo que contradiz o que o cliente escreveu: aviso para conferir. Não troca
//     sozinho: ida e volta têm dias diferentes, duas pessoas viram dois pedidos.
// Nunca decide preço nem vaga.

import { estradaDaCidade, normalizarTexto, palavraParecida } from "./grafia.ts";

export type MensagemDoCliente = { texto: string; em: string };

const fmtDia = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Fortaleza", year: "numeric", month: "2-digit", day: "2-digit" });
const diaDe = (iso: string) => fmtDia.format(new Date(iso));
const somar = (dia: string, n: number) => {
  const d = new Date(`${dia}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const diaDaSemana = (dia: string) => new Date(`${dia}T12:00:00Z`).getUTCDay(); // 0 = domingo

const unico = <T>(valores: T[]): T | null => {
  const s = [...new Set(valores)];
  return s.length === 1 ? s[0] : null;
};

// ---------------------------------------------------------------------------
// Sentido
// ---------------------------------------------------------------------------

/** "pra São Luís", "de Pirapemas pra…" = volta; "pra Pirapemas", "saindo de São Luís" = ida. Os dois = null. */
/** O cliente falou das duas viagens ("ida e volta", "e volto domingo", "a volta é…")? */
export function falouDasDuasViagens(textos: string[]): boolean {
  // "e retorno segunda-feira", "retorno no domingo" é a outra viagem; "no retorno" sozinho é o ponto (issue #401)
  return textos.some((t) =>
    / (ida e volta|volta|voltar|volto|voltando|vou e volto|regresso|retornar|retornando|retorno pra|retorno para|e retorno) /.test(` ${normalizarTexto(t)} `) ||
    / retorno (no|na|dia|em|segunda|terca|quarta|quinta|sexta|sabado|domingo|amanha) /.test(` ${normalizarTexto(t)} `)
  );
}

type PedidoDoPar = {
  tipo?: string | null;
  data?: string | null;
  direcao?: string | null;
  ponto?: string | null;
  bairro?: string | null;
  endereco?: string | null;
  desembarque?: string | null;
  cidade_dita?: string | null;
  duvida?: string | null;
  quantidade?: number | null;
};

const GENERICAS = new Set([
  "rua", "avenida", "av", "casa", "condominio", "residencial", "conjunto", "bloco", "apartamento", "apto", "ap", "perto",
  "proximo", "numero", "lado", "frente", "esquina", "travessa", "estrada", "bairro", "centro", "sao", "luis",
]);
/** Palavras que dizem o lugar (sem "rua", "casa", "condomínio"…). */
const nucleoDoLugar = (t: string | null | undefined) =>
  normalizarTexto(t ?? "")
    .split(" ")
    .filter((p) => p.length >= 3 && !GENERICAS.has(p) && !/^\d+$/.test(p));

/** `x` é o mesmo lugar que `y` (60% das palavras de `x` estão em `y`)? */
function mesmoLugar(x: string | null | undefined, y: string | null | undefined): boolean {
  const px = nucleoDoLugar(x);
  if (!px.length) return false;
  const py = new Set(nucleoDoLugar(y));
  return px.filter((p) => py.has(p)).length / px.length >= 0.6;
}

/**
 * O embarque lido é a resposta do cliente a uma pergunta da equipe sobre a VOLTA ("Na volta, onde
 * lhe busco?" → "lá na Lister Caldas")? Olha a última mensagem da equipe antes da resposta.
 */
export function embarqueRespondeuAVolta(endereco: string | null | undefined, falas: { quem: string; texto: string }[]): boolean {
  if (!nucleoDoLugar(endereco).length) return false;
  for (let i = falas.length - 1; i >= 0; i--) {
    const f = falas[i];
    if (f.quem !== "cliente" || !mesmoLugar(f.texto, endereco)) continue;
    for (let j = i - 1; j >= 0 && j >= i - 4; j--) {
      if (falas[j].quem !== "equipe") continue;
      return / (volta|voltar|retorno) /.test(` ${normalizarTexto(falas[j].texto)} `) && falas[j].texto.includes("?");
    }
    return false;
  }
  return false;
}

const cidadeDoInterior = (t: string | null | undefined): "pirapemas" | "cantanhede" | null => {
  const n = normalizarTexto(t ?? "");
  const p = n.includes("pirapemas") || n.includes("campestre");
  const c = n.includes("cantanhede");
  return p === c ? null : p ? "pirapemas" : "cantanhede";
};

/**
 * O sentido que o cliente escreveu na(s) mensagem(ns) que citam o DIA da viagem ("Volta na terça
 * feira de Cantanhede pro Marsil") vale para a viagem daquele dia (issue #415). Lida no sentido
 * contrário, ela vira: Volta sai da cidade dita (ou da que aparece no embarque lido) e o endereço
 * que era só o nome da cidade sai; Ida perde a cidade da Volta. Sem sentido único no dia, não mexe.
 */
export function pedidosPeloSentidoDoDia<P extends PedidoDoPar>(pedidos: P[], mensagens: MensagemDoCliente[]): P[] {
  let mudou = false;
  const out = pedidos.map((p) => {
    if ((p.tipo ?? "passagem") === "encomenda" || !p.data || (p.direcao !== "ida" && p.direcao !== "volta")) return p;
    // só mensagens que citam UM dia: "segunda pra ir e terça pra volta" não decide nenhum dos dois
    const doDia = mensagens.filter((m) => {
      const ds = datasEscritas([m]);
      return ds.length === 1 && ds[0] === p.data;
    });
    const sentido = sentidoEscrito(doDia.map((m) => m.texto));
    if (!sentido || sentido === p.direcao) return p;
    mudou = true;
    const origem = doDia.map((m) => origemEscrita(m.texto)).find(Boolean) ?? null;
    const aviso = `O cliente escreveu ${sentido === "volta" ? "Volta" : "Ida"} para ${p.data.split("-").reverse().slice(0, 2).join("/")}: ficou na ${sentido === "volta" ? "Volta" : "Ida"}.`;
    if (sentido === "volta") {
      const cidade = (origem?.de === "pirapemas" || origem?.de === "cantanhede" ? origem.de : null) ?? cidadeDoInterior(p.endereco) ??
        cidadeDoInterior(p.desembarque);
      const soACidade = !!p.endereco && cidadeDoInterior(p.endereco) !== null && normalizarTexto(p.endereco).split(" ").length <= 2;
      return {
        ...p,
        direcao: "volta",
        ponto: null,
        bairro: null,
        cidade_dita: cidade,
        endereco: soACidade ? null : (p.endereco ?? null),
        duvida: [p.duvida, aviso].filter(Boolean).join(" "),
      };
    }
    return { ...p, direcao: "ida", ponto: null, cidade_dita: null, duvida: [p.duvida, aviso].filter(Boolean).join(" ") };
  });
  return mudou ? out : pedidos;
}

/**
 * As falas do pedido daquele DIA (issue #419): a conversa em blocos (mensagens com menos de 15 min
 * entre uma e outra); bloco que cita só OUTROS dias é de outro pedido e sai. "De Pirapemas a São
 * Luís… para hoje à tarde" de ontem não diz o sentido do pedido de amanhã.
 */
export function falasDoDia<F extends { texto: string; em: string }>(falas: F[], dia: string | null | undefined): F[] {
  if (!dia) return falas;
  const blocos: F[][] = [];
  for (const f of falas) {
    const ultimo = blocos.at(-1);
    const anterior = ultimo?.at(-1);
    if (ultimo && anterior && Date.parse(f.em) - Date.parse(anterior.em) < 15 * 60 * 1000) ultimo.push(f);
    else blocos.push([f]);
  }
  return blocos
    .filter((b) => {
      const ds = datasEscritas(b);
      return !ds.length || ds.includes(dia);
    })
    .flat();
}

/**
 * Pedido de um dia que JÁ PASSOU não é o pedido atual (issue #419): a conversa em blocos (menos de
 * 15 min entre as mensagens); bloco cujos dias escritos são todos antes de `hoje` vai para o
 * histórico. "Para hoje à tarde… De Pirapemas a São Luís" de ontem não entra no pedido de amanhã.
 * A marca do Agendado (`manter`) nunca sai.
 */
export function semPedidosPassados<F extends { texto: string; em: string; id?: number }>(
  falas: F[],
  hoje: string,
  manter?: number,
): { atuais: F[]; passadas: F[] } {
  const blocos: F[][] = [];
  for (const f of falas) {
    const ultimo = blocos.at(-1);
    const anterior = ultimo?.at(-1);
    if (ultimo && anterior && Date.parse(f.em) - Date.parse(anterior.em) < 15 * 60 * 1000) ultimo.push(f);
    else blocos.push([f]);
  }
  const atuais: F[] = [];
  const passadas: F[] = [];
  for (const b of blocos) {
    const ds = datasEscritas(b);
    const passado = ds.length > 0 && ds.every((d) => d < hoje) && !b.some((f) => manter != null && f.id === manter);
    (passado ? passadas : atuais).push(...b);
  }
  return { atuais, passadas };
}

/** "Gostaria de agendar de novo!", "marca novamente", "reserva outra vez" (issue #419). */
export function pediuDeNovo(textos: string[]): boolean {
  return textos.some((t) =>
    / (agend|marc|reserv|remarc)\w* (de novo|novamente|outra vez|denovo) /.test(` ${normalizarTexto(t)} `) ||
    / (de novo|novamente|denovo) (a|minha|aquela)? ?(passagem|reserva|vaga) /.test(` ${normalizarTexto(t)} `)
  );
}

/** O sentido que o cliente escreveu nas mensagens que citam SÓ aquele dia (null = não escreveu ou os dois). */
export function sentidoDoDiaEscrito(mensagens: MensagemDoCliente[], data: string | null | undefined): "ida" | "volta" | null {
  if (!data) return null;
  const doDia = mensagens.filter((m) => {
    const ds = datasEscritas([m]);
    return ds.length === 1 && ds[0] === data;
  });
  const t = doDia.map((m) => m.texto);
  // "vou voltar segunda-feira com vocês para São Luís" (o rótulo pega "volta", não "voltar")
  const voltar = t.some((x) => / (voltar|volto|voltando|retornar|retorno pra|retorno para) /.test(` ${normalizarTexto(x)} `));
  return sentidoEscrito(t) ?? (voltar ? "volta" : null);
}

/**
 * "Uma passagem na segunda pra ir e na terça pra volta" e a leitura trouxe só UMA viagem
 * (issue #415): monta a outra com o dia que o cliente escreveu depois. A Volta sai da cidade
 * para onde a Ida vai e desce no endereço de São Luís da Ida (embarque a confirmar); a Ida
 * busca no endereço de São Luís onde a Volta desce e desce na cidade de onde a Volta sai.
 * Só com um pedido lido, os dois sentidos falados e UM dia a mais escrito depois do lido.
 */
export function outraViagemDoPar<P extends PedidoDoPar>(pedidos: P[], mensagens: MensagemDoCliente[], hoje: string): P[] {
  if (pedidos.length !== 1) return pedidos;
  const [p] = pedidos;
  const textos = mensagens.map((m) => m.texto);
  if ((p.tipo ?? "passagem") === "encomenda" || !p.data || (p.direcao !== "ida" && p.direcao !== "volta")) return pedidos;
  if (!falouDasDuasViagens(textos)) return pedidos;
  const depois = datasEscritas(mensagens).filter((d) => d >= hoje && d > (p.data as string));
  if (depois.length !== 1) return pedidos;
  const ddmm = (d: string) => d.split("-").reverse().slice(0, 2).join("/");
  const deSaoLuis = [p.endereco, p.bairro].filter(Boolean).join(", ") || null;
  const outra: P = p.direcao === "ida"
    ? {
      ...p,
      data: depois[0],
      direcao: "volta",
      ponto: null,
      bairro: null,
      cidade_dita: cidadeDoInterior(p.desembarque),
      endereco: null,
      desembarque: deSaoLuis,
      duvida: `Volta de ${ddmm(depois[0])} pedida junto com a Ida de ${ddmm(p.data)}: sai da cidade da Ida e desce no endereço de São Luís; embarque a confirmar.`,
    }
    : {
      ...p,
      data: depois[0],
      direcao: "ida",
      ponto: null,
      cidade_dita: null,
      endereco: p.desembarque ?? null,
      bairro: null,
      desembarque: cidadeDoInterior(p.cidade_dita ?? p.endereco) === "pirapemas" ? "Pirapemas" : cidadeDoInterior(p.cidade_dita ?? p.endereco) === "cantanhede" ? "Cantanhede" : null,
      duvida: `Ida de ${ddmm(depois[0])} pedida junto com a Volta de ${ddmm(p.data)}: busca onde a Volta desce; confira o embarque.`,
    };
  return [p, outra];
}

/**
 * "Uma de Ida para Cantanhede e outra de volta" e a leitura trouxe DUAS viagens de dias
 * diferentes no MESMO sentido (o cliente colou o mesmo formulário duas vezes): a segunda é
 * a outra viagem, com embarque e desembarque trocados (issue #401). Só com exatamente duas
 * passagens; senão devolve a mesma lista.
 */
export function segundaViagemEhAOutra<P extends PedidoDoPar>(
  pedidos: P[],
  textos: string[],
  /** a conversa (cliente e equipe): "Na volta, onde lhe busco?" → a resposta é o embarque da Volta */
  falas: { quem: string; texto: string }[] = [],
): P[] {
  if (pedidos.length !== 2 || !falouDasDuasViagens(textos)) return pedidos;
  let [a, b] = [...pedidos].sort((x, y) => String(x.data ?? "").localeCompare(String(y.data ?? "")));
  const sentido = a.direcao;
  if ((a.tipo ?? "passagem") === "encomenda" || (b.tipo ?? "passagem") === "encomenda") return pedidos;
  if (!a.data || !b.data || (sentido !== "ida" && sentido !== "volta") || b.direcao !== sentido) return pedidos;
  const outro = sentido === "ida" ? "volta" : "ida";
  // a leitura já montou a viagem de VOLTA certa (desce onde a outra embarca), só com o rótulo
  // errado: "Na volta, onde lhe busco?" → "Lister Caldas" (issue #419). Troca só o sentido.
  const desceOndeAOutraSobe = (x: P, y: P) => mesmoLugar(x.desembarque, [y.endereco, y.bairro].filter(Boolean).join(" "));
  // o embarque respondeu à pergunta da equipe sobre a volta ("Na volta, onde lhe busco?")
  const respondeuAVolta = (x: P) => sentido === "ida" && embarqueRespondeuAVolta(x.endereco, falas);
  const voltaPelaResposta = respondeuAVolta(b) !== respondeuAVolta(a) ? (respondeuAVolta(b) ? b : a) : null;
  const jaDeVolta = voltaPelaResposta ?? (desceOndeAOutraSobe(b, a) && !desceOndeAOutraSobe(a, b))
    ? b
    : a.data === b.data && desceOndeAOutraSobe(a, b) && !desceOndeAOutraSobe(b, a)
    ? a
    : null;
  if (jaDeVolta) {
    if (jaDeVolta === a) [a, b] = [b, a];
    const paraVolta = outro === "volta";
    const cidade = cidadeDoInterior(b.endereco) ?? cidadeDoInterior(a.desembarque);
    const virada: P = {
      ...b,
      direcao: outro,
      ponto: paraVolta ? null : b.ponto ?? null,
      bairro: paraVolta ? null : b.bairro ?? null,
      cidade_dita: paraVolta ? (b.cidade_dita ?? cidade) : null,
      duvida: [b.duvida, `O cliente pediu ida e volta e a viagem de ${b.data!.split("-").reverse().slice(0, 2).join("/")} desce onde a outra embarca: é a ${paraVolta ? "Volta" : "Ida"}. Confira.`]
        .filter(Boolean)
        .join(" "),
    };
    return pedidos.map((p) => (p === b ? virada : p));
  }
  if (a.data === b.data) return pedidos;
  const deSaoLuis = [b.endereco, b.bairro].filter(Boolean).join(", ") || null;
  const virada: P = {
    ...b,
    direcao: outro,
    ponto: null,
    bairro: null,
    // Ida → Volta: sobe onde a Ida descia e desce no endereço de São Luís; Volta → Ida: o contrário
    endereco: b.desembarque ?? null,
    desembarque: outro === "volta" ? deSaoLuis : (b.endereco ?? null),
    cidade_dita: outro === "volta" ? (b.cidade_dita ?? null) : null,
    duvida: [b.duvida, `O cliente pediu ida e volta e as duas viagens vieram no mesmo sentido: a de ${b.data.split("-").reverse().slice(0, 2).join("/")} ficou na ${outro === "volta" ? "Volta" : "Ida"}, com embarque e desembarque trocados. Confira.`]
      .filter(Boolean)
      .join(" "),
  };
  return pedidos.map((p) => (p === b ? virada : p));
}

/**
 * O SENTIDO SAI DA ORDEM DAS PARADAS (dono, 14/11 — issues #406 e #407). A Ida sai de São Luís e
 * vai até Pirapemas; a Volta sai de Pirapemas e vai até São Luís, pelo mesmo caminho:
 *   São Luís → Periz → Bacabeira → Santa Rita → Entroncamento → Miranda → Matões → Povoado Sozinho/Palmeiral → Cantanhede → Campestre → Pirapemas
 * Destino DEPOIS da origem nessa ordem = Ida; destino ANTES = Volta. "De Cantanhede pra Pirapemas" é
 * Ida (a Volta já passou por Cantanhede vinda de Pirapemas); "de Pirapemas pra Cantanhede" é Volta.
 * Só a origem: São Luís = Ida; Pirapemas/Cantanhede = Volta (o mais comum). Vale sobre o destino
 * sozinho ("pra Cantanhede" de quem sai de Pirapemas não é Ida).
 */
export const ORDEM_DA_IDA = ["sao luis", "periz", "bacabeira", "santa rita", "entroncamento", "miranda", "matoes", "povoado sozinho", "palmeiral", "cantanhede", "campestre", "pirapemas"] as const;
type Parada = (typeof ORDEM_DA_IDA)[number];
const ENTRE_MATOES_E_CANTANHEDE: Parada[] = ["povoado sozinho", "palmeiral"];

const NOME_DA_PARADA: Record<Parada, string> = {
  "sao luis": "São Luís",
  periz: "Periz",
  bacabeira: "Bacabeira",
  "santa rita": "Santa Rita",
  entroncamento: "Entroncamento",
  miranda: "Miranda do Norte",
  matoes: "Matões do Norte",
  "povoado sozinho": "Povoado Sozinho",
  palmeiral: "Palmeiral",
  cantanhede: "Cantanhede",
  campestre: "Campestre",
  pirapemas: "Pirapemas",
};

const PARADA = "(sao luis|slz|periz|bacabeira|santa rita|entroncamento|miranda(?: do norte)?|matoes(?: do norte)?|povoado sozinho|palmeiral|cantanhede|campestre|pirapemas)";
// "pra", "pro", "para", "p/", "até" (issue #415: "de Cantanhede pro Marsil")
const PARA = "(?:pra|pro|para|p|a|ate|ir pra|ir pro|ir para)";
const RE_DE_PARA = new RegExp(` (?:de|saindo de|sair de|saio de|vindo de|venho de|daqui de) ${PARADA} ${PARA} ${PARADA} `);
/** origem do interior ou São Luís com destino QUALQUER (fora da rota: condomínio, bairro, casa de alguém) */
const RE_DE_PARA_LUGAR = new RegExp(` (?:de|saindo de|sair de|saio de|vindo de|venho de|daqui de) ${PARADA} ${PARA} [a-z]`);
const RE_PAR_COM_BARRA = new RegExp(` ${PARADA} qbarraq ${PARADA} `);
const RE_SO_ORIGEM = new RegExp(` (de|saindo de|sair de|saio de|vindo de|venho de|daqui de) ${PARADA} `);

/**
 * "Vindo de Pirapemas antes da entrada da rua…" explica onde fica a casa na pista (de que lado a van chega),
 * não de onde o passageiro sai (issue #514).
 */
const RE_LADO_DA_PISTA = new RegExp(
  ` (?:vindo|vem|vinda|venho|sentido) (?:de |da )?${PARADA} (?:e |fica |logo |um pouco |bem )?(?:antes|depois|passando|perto|proximo|em frente|a direita|a esquerda|do lado|lado|na entrada|no inicio|primeir[ao]|segund[ao]) `,
);

function parada(t: string): Parada | null {
  const n = t.replace(/ do norte$/, "");
  if (n === "slz") return "sao luis";
  return (ORDEM_DA_IDA as readonly string[]).includes(n) ? (n as Parada) : null;
}

export type OrigemDoTrecho = {
  sentido: "ida" | "volta";
  /** de onde sai (parada da rota) */
  de: Parada;
  /** para onde vai, se disse */
  para: Parada | null;
};

/** O sentido do trecho pela ordem das paradas (null = mesma parada). */
export function sentidoDoTrecho(de: Parada, para: Parada): "ida" | "volta" | null {
  // Palmeiral e Povoado Sozinho: os dois ficam entre Matões e Cantanhede, sem ordem certa entre si (issue #512)
  if (ENTRE_MATOES_E_CANTANHEDE.includes(de) && ENTRE_MATOES_E_CANTANHEDE.includes(para)) return null;
  const a = ORDEM_DA_IDA.indexOf(de);
  const b = ORDEM_DA_IDA.indexOf(para);
  return a === b ? null : a < b ? "ida" : "volta";
}

/** Origem escrita numa frase: "de Cantanhede pra Pirapemas", "saindo de São Luís". "Sou de Pirapemas" sozinho não conta. */
/** Paradas de uma palavra só: o nome escrito errado ("entrocamento", "catanhede") vira o certo (issue #465). */
const PARADAS_DE_UMA_PALAVRA = ["bacabeira", "entroncamento", "miranda", "matoes", "cantanhede", "campestre", "pirapemas"];
export function paradasCorrigidas(textoNormalizado: string): string {
  return textoNormalizado
    .split(" ")
    .map((w) => (w.length >= 6 && !PARADAS_DE_UMA_PALAVRA.includes(w) ? (PARADAS_DE_UMA_PALAVRA.find((c) => palavraParecida(w, c)) ?? w) : w))
    .join(" ");
}

/** "do povoado Palmeiral" vira "de palmeiral"; "pro Sozinho", "pro povoado sozinho" (issue #512). */
function comPovoados(n: string): string {
  // "Peris", "Perizes", "Periz de Baixo" (issue #515): antes de Bacabeira, não é Pirapemas
  const comPeriz = n.replace(/ (?:periz|peris|perizes|perises)(?: de (?:baixo|cima))?(?= )/g, " periz");
  return comPeriz.replace(
    / (d[eo]|no|em|pr[oa]|para|ao?|ate)(?: o| ao)?(?: povoado(?: d[eo])?)? (palmeiral|sozinho)(?= )/g,
    (_m, prep: string, nome: string) =>
      ` ${({ do: "de", no: "em", ao: "a" } as Record<string, string>)[prep] ?? prep} ${nome === "sozinho" ? "povoado sozinho" : nome}`,
  );
}

export function origemEscrita(texto: string): OrigemDoTrecho | null {
  const n = comPovoados(` ${paradasCorrigidas(normalizarTexto(texto))} `);
  // "Pirapemas/ São Luís", "São Luís x Cantanhede", "Cantanhede → São Luís": origem/destino (issue #419)
  const barra = comPovoados(` ${normalizarTexto(String(texto ?? "").replace(/\s*(?:\/|->|→|\bx\b)\s*/gi, " qbarraq "))} `).match(RE_PAR_COM_BARRA);
  if (barra) {
    const de = parada(barra[1]);
    const para = parada(barra[2]);
    const sentido = de && para ? sentidoDoTrecho(de, para) : null;
    if (de && para && sentido) return { sentido, de, para };
  }
  const trecho = n.match(RE_DE_PARA);
  if (trecho) {
    const de = parada(trecho[1]);
    const para = parada(trecho[2]);
    const sentido = de && para ? sentidoDoTrecho(de, para) : null;
    if (de && para && sentido) return { sentido, de, para };
  }
  // "de Cantanhede pro Marsil": destino fora da rota = o lado de São Luís (issue #415)
  const lugar = n.match(RE_DE_PARA_LUGAR);
  if (lugar) {
    const de = parada(lugar[1]);
    if (de === "sao luis") return { sentido: "ida", de, para: null };
    if (de === "pirapemas" || de === "cantanhede") return { sentido: "volta", de, para: null };
  }
  // só a origem: precisa de "saindo/vindo de" ("de Pirapemas" sozinho pode ser "sou de Pirapemas")
  const so = n.match(RE_SO_ORIGEM);
  if (so && so[1] !== "de" && !RE_LADO_DA_PISTA.test(n)) {
    const de = parada(so[2]);
    if (de === "sao luis") return { sentido: "ida", de, para: null };
    if (de === "pirapemas" || de === "cantanhede") return { sentido: "volta", de, para: null };
  }
  return null;
}

// "vaga pra ir sao Luís", sem preposição, também é ir PARA São Luís (issue #514)
const RE_IR_PARA_SAO_LUIS = / (ir|vou|vamos|indo)(?: (?:em|pra|pro|para|a|ate|no|na))? (sao luis|slz|s luis|sao luiz) /;
const RE_IR_PARA_O_INTERIOR = / (ir|vou|vamos|indo)(?: (?:em|pra|pro|para|a|ate))? (pirapemas|cantanhede) /;

/**
 * "Quanto é pra buscar em casa e deixar aqui em casa, aqui na minha, em Cantanhede?" (issue #494):
 * onde DEIXAR é o destino. "Deixar marcada", "deixar uma vaga pra sair em…" não é desembarque.
 */
const RE_DEIXAR_EM =
  / (?:deixar|levar|trazer) (?:(?!sair|saindo|saio|buscar|pegar|embarc|agend|marcad|reserv|vaga|passage)[a-z0-9]+ ){0,8}?(?:em|no|na|pra|para|ate) (pirapemas|cantanhede|sao luis|slz|sao luiz) /;
const RE_BUSCAR_EM = / (?:buscar|busca|pegar|pega|embarc\w*|saindo|sair|saio) (?:[a-z0-9]+ ){0,4}?(?:em|de|no|na) (pirapemas|cantanhede|sao luis|slz|sao luiz) /;

function sentidoDeOndeDeixar(n: string): "ida" | "volta" | null {
  const deixar = n.match(RE_DEIXAR_EM);
  if (!deixar) return null;
  const interior = deixar[1] === "pirapemas" || deixar[1] === "cantanhede";
  const buscar = n.match(RE_BUSCAR_EM);
  // busca e deixa do mesmo lado (ou a busca também no interior): o trecho decide, não esta regra
  if (buscar && (buscar[1] === "pirapemas" || buscar[1] === "cantanhede") === interior) return null;
  return interior ? "ida" : "volta";
}

/** "Msm endereço q me deixou hj": embarca onde a última viagem o deixou (issue #494). */
const RE_ONDE_DEIXOU =
  / (?:mesm[oa]|msm[oa]?) (?:endereco|lugar|local|canto|casa|ponto|rua) (?:em |no |na )?(?:q|que|onde|aonde)(?: (?:voce|vc|voces|vcs|senhor|o senhor|a van|o onibus))?(?: me| nos)? (?:deixou|deixaram|desci|descemos) /;

export function pedeDeOndeDeixou(textos: string[]): boolean {
  return textos.some((t) => RE_ONDE_DEIXOU.test(` ${normalizarTexto(t)} `));
}

/**
 * Se o cliente embarca onde a última viagem o deixou, a viagem é no sentido CONTRÁRIO: foi na Ida de
 * hoje e desceu em Cantanhede → Volta saindo de Cantanhede. Vale a última viagem de até 7 dias; no mesmo
 * dia com Ida e Volta, a última foi a Volta.
 */
export function viagemDeOndeDeixou(
  textos: string[],
  viagens: { data: string; direcao: string; desembarque?: string | null }[],
  hoje: string,
): { direcao: "ida" | "volta"; cidade: "pirapemas" | "cantanhede" | null; ultima: string } | null {
  if (!pedeDeOndeDeixou(textos)) return null;
  const limite = new Date(`${hoje}T12:00:00Z`);
  limite.setUTCDate(limite.getUTCDate() - 7);
  const desde = limite.toISOString().slice(0, 10);
  const passadas = viagens
    .filter((v) => v.data <= hoje && v.data >= desde)
    .sort((a, b) => b.data.localeCompare(a.data) || (a.direcao === "volta" ? -1 : 1));
  const ultima = passadas[0];
  if (!ultima) return null;
  const direcao = ultima.direcao === "volta" ? "ida" : "volta";
  const n = ` ${normalizarTexto(ultima.desembarque ?? "")} `;
  const cidades = (["pirapemas", "cantanhede"] as const).filter((c) => n.includes(` ${c} `));
  return { direcao, cidade: direcao === "volta" && cidades.length === 1 ? cidades[0] : null, ultima: `${ultima.direcao} ${ultima.data}` };
}

export function sentidoEscrito(textos: string[]): "ida" | "volta" | null {
  const achados: ("ida" | "volta")[] = [];
  for (const t of textos) {
    const origem = origemEscrita(t);
    if (origem) {
      achados.push(origem.sentido);
      continue;
    }
    const n = ` ${normalizarTexto(t)} `;
    const deixar = sentidoDeOndeDeixar(n);
    if (deixar) {
      achados.push(deixar);
      continue;
    }
    // "uma vaga para ir em S.Luís" é ir PARA São Luís = Volta; "pra ir pra Pirapemas" = Ida (issue #419)
    if (RE_IR_PARA_SAO_LUIS.test(n)) {
      achados.push("volta");
      continue;
    }
    if (RE_IR_PARA_O_INTERIOR.test(n)) {
      achados.push("ida");
      continue;
    }
    // o DESTINO vence a palavra ida/volta (issue #476): quem mora no interior chama de "ida" a viagem
    // para São Luís ("Ida pra São Luís" saindo de Pirapemas = Volta) e de "volta" a viagem para casa
    // ("volta pra Pirapemas" = Ida). Só um destino na mensagem; os dois = segue para o rótulo.
    const paraSaoLuis = / (pra|pro|para|p|ate) (sao luis|slz|s luis|sao luiz) /.test(n);
    const paraOInterior = / (pra|pro|para|p|ate) (pirapemas|cantanhede) /.test(n);
    if (paraSaoLuis !== paraOInterior) {
      achados.push(paraSaoLuis ? "volta" : "ida");
      continue;
    }
    // "Volta na terça…", "a ida é segunda": o rótulo escrito diz o sentido (issue #415); os dois = nenhum
    const rotuloVolta = / volta /.test(n);
    const rotuloIda = / (ida|pra ir|para ir) /.test(n);
    if (rotuloVolta !== rotuloIda) {
      achados.push(rotuloVolta ? "volta" : "ida");
      continue;
    }
    // sem origem dita, o destino diz o sentido
    if (/ (pra|pro|para|p|ate|ir pra|ir pro|ir para) (sao luis|slz|s luis|sao luiz) /.test(n)) achados.push("volta");
    if (/ (pra|pro|para|p|ate|ir pra|ir pro|ir para) (pirapemas|cantanhede) /.test(n)) achados.push("ida");
  }
  return unico(achados);
}

// rua, referência ou "aqui": o endereço de onde ele SAI
const ENDERECO_DEPOIS = "(rua|r|travessa|tv|avenida|av|estrada|beco|praca|povoado|vila|bairro|perto|proximo|frente|ao lado|atras|casa|bar|mercado|mercearia|igreja|escola|posto|loja)";
const RE_CIDADE_E_ENDERECO = new RegExp(` (pirapemas|cantanhede) ${ENDERECO_DEPOIS} `);
// "moro em Cantanhede" fica de fora: quem mora lá também vai para casa (Ida)
const RE_AQUI_NA_CIDADE = / (aqui|daqui|to|estou) (em|no|na|de)? ?(pirapemas|cantanhede) /;
// "pra Pirapemas, rua X" é onde ele DESCE (Ida): a cidade não pode vir depois de uma palavra de destino
const RE_DESTINO_ANTES = / (pra|pro|para|p|ate|ir|deixar|deixa|descer|desce|ficar|fico|chegar|chego|levar|voltar|volto) (em |no |na |a |o )?(pirapemas|cantanhede) /;

/**
 * O cliente escreveu o ENDEREÇO DE ONDE SAI no interior: "Cantanhede rua do cajueiro bar nascer do sol",
 * "aqui em Pirapemas" — então é Volta (issue #504, caso 2d59a917). A cidade que vem depois de "pra", "até",
 * "deixar", "ficar"… é destino e não conta; texto que também fala de São Luís como origem não conta.
 */
export function embarqueNoInteriorEscrito(textos: string[]): boolean {
  return textos.some((t) => {
    const n = ` ${normalizarTexto(t)} `;
    if (RE_DESTINO_ANTES.test(n) || / (de|saindo de|sai de) (sao luis|slz|s luis|sao luiz) /.test(n)) return false;
    return RE_CIDADE_E_ENDERECO.test(n) || RE_AQUI_NA_CIDADE.test(n);
  });
}

const RESPOSTA_DE_SIM = /^(sim|isso|certo|exato|correto|isso mesmo|e isso|pode ser|ok|blz|beleza|s)\b/;

/**
 * O trecho pedido: o que o CLIENTE escreveu, ou o que a EQUIPE disse e ele confirmou logo
 * depois ("De pirapemas pra Cantanhede, certo?" → "Isso"). Vale o mais recente; sentidos
 * diferentes = null.
 */
export function origemDoPedido(falas: { quem: string; texto: string }[]): OrigemDoTrecho | null {
  const achadas: OrigemDoTrecho[] = [];
  for (let i = 0; i < falas.length; i++) {
    const m = falas[i];
    const origem = origemEscrita(m.texto);
    if (!origem) continue;
    if (m.quem === "cliente") {
      achadas.push(origem);
      continue;
    }
    if (m.quem !== "equipe") continue;
    for (let k = i + 1; k < falas.length && k <= i + 3; k++) {
      const r = falas[k];
      if (r.quem === "equipe") break;
      if (r.quem !== "cliente") continue;
      if (RESPOSTA_DE_SIM.test(normalizarTexto(r.texto))) achadas.push(origem);
      break;
    }
  }
  if (new Set(achadas.map((a) => a.sentido)).size !== 1) return null;
  return achadas.at(-1) ?? null;
}

/** A equipe perguntou onde buscar: "Qual o endereço pra lhe buscar?", "Onde te pegamos?" */
const RE_ONDE_BUSCAR =
  / (?:(?:qual|quau|manda|mande|me passa|envie?) (?:e )?(?:o |seu |a )?(?:endereco|localizacao)|(?:onde|aonde)(?: [a-z]+){0,4} (?:buscar|buscamos|busco|pegar|pegamos|pego|embarca|embarque)|(?:te|lhe) (?:buscamos|busco|pegamos|pego) (?:onde|aonde)) /;

/**
 * A cidade (Pirapemas ou Cantanhede) que o cliente escreveu ao RESPONDER onde buscar: "Qual o endereço pra lhe
 * buscar?" → "Vila Exemplo Cantanhede" (issue #514). É o lugar da casa: vale sobre cidade citada de passagem
 * ("vindo de Pirapemas, antes da entrada…"). Duas cidades na resposta, ou destino escrito, não decidem.
 */
export function cidadeNaRespostaDoEndereco(falas: { quem: string; texto: string }[]): "pirapemas" | "cantanhede" | null {
  let perguntou = false;
  let cidade: "pirapemas" | "cantanhede" | null = null;
  const achadas = new Set<"pirapemas" | "cantanhede">();
  for (const f of falas) {
    const n = ` ${paradasCorrigidas(normalizarTexto(f.texto))} `;
    if (f.quem === "equipe") {
      if (RE_ONDE_BUSCAR.test(n)) {
        perguntou = true;
        achadas.clear();
        cidade = null;
      } else if (achadas.size) {
        perguntou = false;
      }
      continue;
    }
    if (f.quem !== "cliente" || !perguntou) continue;
    // destino ("pra Cantanhede", "até Pirapemas") e lado da pista não são o lugar da casa
    const limpo = estradaDaCidade(n)
      .replace(/ (?:vindo|vem|vinda|venho|sentido|saindo|indo|quem vem) (?:de |da |pra |para )?(?:pirapemas|cantanhede)(?= )/g, " ")
      .replace(/ (?:pra|pro|para|ate|a) (?:pirapemas|cantanhede)(?= )/g, " ");
    for (const c of ["pirapemas", "cantanhede"] as const) if (limpo.includes(` ${c} `)) achadas.add(c);
    cidade = achadas.size === 1 ? [...achadas][0] : null;
  }
  return cidade;
}

// palavras que não identificam o lugar ("rua", "perto", "casa"…): não contam para comparar endereços (issue #585)
const PALAVRAS_COMUNS_DO_ENDERECO = new Set([
  "rua", "casa", "perto", "proximo", "proxima", "frente", "bairro", "numero", "travessa", "avenida", "aqui", "para",
  "onde", "minha", "buscar", "mesmo", "isso", "localizacao", "enviada", "embarque", "quero", "amanha", "hoje", "lado",
  "depois", "antes", "esquina", "favor", "obrigado", "obrigada", "certo", "pode", "seria", "fica", "estou", "esperar",
  "audio", "tarde", "noite", "manha", "bom", "boa", "dia", "pois", "entao", "senhor", "senhora", "valor", "passagem",
  "passagens", "vaga", "vagas", "horas", "horario", "querer", "qual", "passa", "quanto", "endereco", "confirmar",
]);

function palavrasDoLugar(texto: string): string[] {
  return normalizarTexto(texto.replace(/https?:\/\/\S+/g, " "))
    .split(" ")
    .filter((p) => p.length >= 4 && !/^\d+$/.test(p) && !PALAVRAS_COMUNS_DO_ENDERECO.has(p));
}

/** Tudo o que o cliente escreveu depois da ÚLTIMA pergunta da equipe sobre onde buscar (issue #585). */
export function respostaDoEndereco(falas: { quem: string; texto: string }[]): string | null {
  let resposta: string[] | null = null;
  for (const f of falas) {
    if (f.quem === "equipe" && RE_ONDE_BUSCAR.test(` ${normalizarTexto(f.texto)} `)) resposta = [];
    else if (f.quem === "cliente" && resposta) resposta.push(f.texto);
  }
  return resposta?.length ? resposta.join(" | ") : null;
}

// a resposta descreve um lugar: rua, número, casa, perto de…, condomínio, vila…
const RE_CARA_DE_ENDERECO =
  / (?:rua|r|av|avenida|travessa|tv|alameda|estrada|rodovia|bairro|casa|perto|proximo|proxima|frente|lado|esquina|condominio|residencial|conjunto|vila|povoado|bloco|apto|ap|numero|n|\d+\w?) /;

/**
 * A equipe perguntou onde buscar, o cliente respondeu, e a leitura pôs no embarque um lugar sem NENHUMA palavra
 * dessa resposta (issue #585: o embarque saiu de uma mensagem do pedido anterior). Devolve o aviso de "não bate"
 * (o bot pergunta o embarque ao cliente; no Agendado, pendência) ou null. Erro de escrita é tolerado.
 */
export function embarqueForaDaResposta(
  lido: { pickup_detail?: string | null; pickup_neighborhood?: string | null },
  falas: { quem: string; texto: string }[],
): string | null {
  const resposta = respostaDoEndereco(falas);
  if (!resposta || !RE_CARA_DE_ENDERECO.test(` ${normalizarTexto(resposta.replace(/https?:\/\/\S+|\[[^\]]*sem transcri[^\]]*\]/g, " "))} `)) return null;
  const daResposta = palavrasDoLugar(resposta);
  const lidas = normalizarTexto(`${lido.pickup_detail ?? ""} ${lido.pickup_neighborhood ?? ""}`).split(" ").filter(Boolean);
  if (!daResposta.length || !lidas.length) return null;
  if (daResposta.some((p) => lidas.some((l) => l === p || (l.length >= 4 && palavraParecida(l, p))))) return null;
  return `o cliente escreveu o embarque "${resposta.slice(0, 80)}" e a reserva ficou com "${String(lido.pickup_detail ?? lido.pickup_neighborhood).slice(0, 80)}"`;
}

/** Cidade de embarque da Volta (o ponto): Campestre vai no ponto Pirapemas; outra cidade do caminho, no Cantanhede (#326). */
export function pontoDaVoltaPelaOrigem(de: Parada): "pirapemas" | "cantanhede" | null {
  if (de === "pirapemas" || de === "campestre") return "pirapemas";
  if (de === "sao luis") return null;
  return "cantanhede";
}

const temANome = (texto: string | null | undefined, p: Parada) => normalizarTexto(texto ?? "").includes(p === "povoado sozinho" ? "sozinho" : p === "periz" ? "peri" : p);

/**
 * O pedido segue o trecho dito (issue #407): sentido pela ordem das paradas, embarque na cidade de
 * onde sai e desembarque na de destino. Volta: o ponto é a cidade (Campestre = Pirapemas; outras do
 * caminho = Cantanhede, com a cidade no endereço) e o bairro de São Luís lido por engano sai. Ida
 * saindo de uma cidade do interior ("de Cantanhede pra Pirapemas"): ponto Outros com a cidade.
 */
export function pedidosPelaOrigem<P extends PedidoDoPar>(pedidos: P[], origem: OrigemDoTrecho | null): P[] {
  if (!origem) return pedidos;
  // várias viagens (Ida e Volta, dois dias): o trecho dito vale para a do DIA em que foi escrito
  // (pedidosPeloSentidoDoDia), não para todas — "De Pirapemas a São Luís… dia 15" não vira a Ida
  // do dia 14 em Volta (issue #419)
  const viagens = new Set(pedidos.filter((p) => (p.tipo ?? "passagem") !== "encomenda").map((p) => `${p.data}|${p.direcao}`));
  if (viagens.size > 1) return pedidos;
  let mudou = false;
  const destino = origem.para ? NOME_DA_PARADA[origem.para] : null;
  const nomeDe = NOME_DA_PARADA[origem.de];
  const out = pedidos.map((p) => {
    if ((p.tipo ?? "passagem") === "encomenda") return p;
    const naCidade = (end: string | null | undefined) => (temANome(end, origem.de) ? (end ?? null) : [nomeDe, end].filter(Boolean).join(", "));
    let novo: P | null = null;
    if (origem.sentido === "volta") {
      const ponto = pontoDaVoltaPelaOrigem(origem.de);
      const doCaminho = origem.de !== "pirapemas" && origem.de !== "cantanhede";
      if (p.direcao !== "volta" || p.bairro || (ponto && cidadeDaVoltaTexto(p.cidade_dita) !== ponto)) {
        novo = {
          ...p,
          direcao: "volta",
          ponto: null,
          bairro: null,
          cidade_dita: ponto,
          endereco: doCaminho ? naCidade(p.endereco) : (p.endereco ?? null),
          desembarque: p.desembarque || destino,
        };
      }
    } else if (origem.de === "sao luis") {
      if (p.direcao !== "ida") {
        novo = { ...p, direcao: "ida", ponto: null, cidade_dita: null, desembarque: p.desembarque || destino };
      }
    } else if (p.direcao !== "ida" || p.ponto !== "outro" || p.bairro) {
      // Ida que sobe numa cidade do interior: ponto Outros, com a cidade no endereço
      novo = { ...p, direcao: "ida", ponto: "outro", bairro: null, cidade_dita: null, endereco: naCidade(p.endereco), desembarque: p.desembarque || destino };
    }
    if (!novo) return p;
    mudou = true;
    const trecho = `${nomeDe}${destino ? ` para ${destino}` : ""}`;
    return {
      ...novo,
      duvida: [p.duvida, `Trecho ${trecho}: é a ${origem.sentido === "ida" ? "Ida" : "Volta"} (pela ordem das paradas).`].filter(Boolean).join(" "),
    };
  });
  return mudou ? out : pedidos;
}

const RE_CIDADE_DO_INTERIOR = /(?:^| )(pirapemas|pirapema|piraprmas|cantanhede|catanhede|cantanhed|cantanedi)(?: |$)/;
/** Antes da cidade, na mesma linha: é o destino ("vou pra", "fico em", "destino") ou o nome de uma rua/residencial. */
const RE_CIDADE_E_DESTINO = / (pra|pro|para|p|ate|destino|vou|vamos|ir|ficar|fico|fica|desco|descer|deixar|chegar|chego|volto|voltar|sou|natural|morava|familia|mae|pai) /;
const RE_NOME_DE_RUA = / (residencial|conjunto|condominio|vila|rua|avenida|av|travessa|tv|bairro|loteamento) $/;
const RE_CAMPO_DE_DESTINO = / (ficar|fica|fico|desembarque|desembarcar|destino|desce|descer|deixar|vai ficar) /;
const RE_MARCA_DE_ENDERECO = / (rua|r|avenida|av|travessa|tv|praca|povoado|endereco|centro|bairro|perto|proximo|px|prox|casa|esquina|numero) /;

/**
 * A cidade do interior escrita como o lugar do ENDEREÇO do cliente (issue #419): "Rua Newton
 * Belo 233 - Centro / Pirapemas (px ao hospital)", "Endereço Rua do Bacuri" + "Cantanhede".
 * Só vale com uma marca de endereço na mesma linha, na linha de cima ou na mensagem anterior
 * (cidade sozinha), e NUNCA como destino ("vou pra Pirapemas", "fico em Cantanhede") nem como
 * nome de rua/residencial ("Residencial Pirapemas"). As duas cidades = null.
 */
export function cidadeDoEnderecoEscrito(textos: string[]): { cidade: "pirapemas" | "cantanhede"; linha: string } | null {
  const achadas = new Map<string, string>();
  for (let i = 0; i < textos.length; i++) {
    const linhas = String(textos[i] ?? "").split(/\n+/).map((l) => l.trim()).filter(Boolean);
    for (let k = 0; k < linhas.length; k++) {
      const n = ` ${normalizarTexto(linhas[k])} `;
      const m = n.match(RE_CIDADE_DO_INTERIOR);
      if (!m) continue;
      const antes = ` ${n.slice(0, m.index! + 1).trim()} `;
      if (RE_CIDADE_E_DESTINO.test(antes) || RE_NOME_DE_RUA.test(antes)) continue;
      // formulário: a resposta de "Onde você vai ficar? (Cidade, Rua…)" é o DESTINO (issue #419)
      if (linhas.slice(Math.max(0, k - 3), k).some((l) => RE_CAMPO_DE_DESTINO.test(` ${normalizarTexto(l)} `))) continue;
      const cidade = m[1].startsWith("pira") ? "pirapemas" : "cantanhede";
      const soACidade = normalizarTexto(linhas[k]).split(" ").length <= 2;
      let linha: string | null = null;
      const acima = k > 0 ? linhas[k - 1] : null;
      const acimaEhEndereco = !!acima && RE_MARCA_DE_ENDERECO.test(` ${normalizarTexto(acima)} `) && !RE_CIDADE_E_DESTINO.test(` ${normalizarTexto(acima)} `);
      if (acimaEhEndereco) linha = `${acima} — ${linhas[k]}`;
      else if (RE_MARCA_DE_ENDERECO.test(n) && !soACidade) linha = linhas[k];
      else if (soACidade && linhas.length === 1 && i > 0) {
        const anterior = String(textos[i - 1] ?? "").trim();
        if (RE_MARCA_DE_ENDERECO.test(` ${normalizarTexto(anterior)} `) && !RE_CIDADE_DO_INTERIOR.test(normalizarTexto(anterior))) {
          linha = `${anterior} — ${linhas[k]}`;
        }
      }
      if (linha) achadas.set(cidade, linha);
    }
  }
  if (achadas.size !== 1) return null;
  const [[cidade, linha]] = [...achadas];
  return { cidade: cidade as "pirapemas" | "cantanhede", linha: linha.replace(/^endere[cç]o:?\s*/i, "").slice(0, 200) };
}

/**
 * Ida com busca em casa, mas o endereço é de Pirapemas/Cantanhede: não existe busca em casa em
 * São Luís num endereço do interior — é a Volta saindo de lá (issue #419). O que foi lido como
 * embarque em São Luís, quando o leitor pôs a cidade como destino, é onde o cliente DESCE.
 */
export function voltaPeloEnderecoDoInterior<P extends PedidoDoPar>(
  p: P,
  achado: { cidade: "pirapemas" | "cantanhede"; linha: string },
  porQue: string,
): P {
  const destinoEraACidade = !p.desembarque || cidadeDoInterior(p.desembarque) === achado.cidade;
  const lidoEhOEndereco = mesmoLugar(p.endereco, achado.linha) || cidadeDoInterior(p.endereco) === achado.cidade;
  const desceEmSaoLuis = lidoEhOEndereco ? null : [p.endereco, p.bairro].filter(Boolean).join(", ") || null;
  return {
    ...p,
    direcao: "volta",
    ponto: null,
    bairro: null,
    cidade_dita: achado.cidade,
    endereco: lidoEhOEndereco ? (p.endereco ?? achado.linha) : achado.linha,
    desembarque: destinoEraACidade ? desceEmSaoLuis : (p.desembarque ?? null),
    duvida: [p.duvida, `${porQue}: é a Volta saindo de ${achado.cidade === "pirapemas" ? "Pirapemas" : "Cantanhede"}, não busca em casa em São Luís.`]
      .filter(Boolean)
      .join(" "),
  };
}

function cidadeDaVoltaTexto(v: string | null | undefined): string | null {
  const n = normalizarTexto(v ?? "");
  return n.includes("pirapemas") ? "pirapemas" : n.includes("cantanhede") ? "cantanhede" : null;
}

// ---------------------------------------------------------------------------
// Dia
// ---------------------------------------------------------------------------

// formas aceitas (com os erros comuns); "quarto", "quinto" e "Domingos" (nome) NÃO são dia
const SEMANA: Record<string, number> = {
  domingo: 0, segunda: 1, terca: 2, quarta: 3, quinta: 4, sexta: 5, sesta: 5, sabado: 6, sabdo: 6, sabadu: 6,
};

// Mensagem sobre encomenda é outro pedido: o dia dela não é o da passagem ("pra pegar hoje a
// encomenda" de manhã não é o dia das passagens pedidas à tarde — issue #451).
const FALA_DE_ENCOMENDA = /\b(encomendas?|pacotes?|mercadorias?)\b/;

/** As mensagens do pedido de passagem, sem as que falam de encomenda (issue #451). */
export function semFalaDeEncomenda(mensagens: MensagemDoCliente[]): MensagemDoCliente[] {
  return mensagens.filter((m) => !FALA_DE_ENCOMENDA.test(normalizarTexto(String(m.texto ?? "").toLowerCase())));
}

/**
 * Datas que o cliente escreveu, contadas do DIA DE CADA MENSAGEM: hoje, amanhã
 * ("amnh", "amh"), depois de amanhã, dia da semana ("sexta", "sesta"), "dia 14", "14/11".
 */
/**
 * Os dias que o cliente escreveu por nome ou número ("segunda-feira", "dia 30"), sem "hoje"/"amanhã": num áudio
 * transcrito, "amanhã" pode ser erro; o dia da semana dito não (issue #581: "hoje à noite eu vou cantar…
 * segunda de manhã" é o pedido de segunda).
 */
export function datasFirmesEscritas(mensagens: MensagemDoCliente[]): string[] {
  return datasEscritas(
    mensagens.map((m) => ({ ...m, texto: m.texto.replace(/(?:depois de )?(?:hoje|amanh[aã])(?![\p{L}])/giu, " ") })),
  );
}

export function datasEscritas(mensagens: MensagemDoCliente[]): string[] {
  const out: string[] = [];
  for (const m of mensagens) {
    const base = diaDe(m.em);
    const cru = String(m.texto ?? "").toLowerCase();
    for (const [, d, mes] of cru.matchAll(/\b(\d{1,2})\/(\d{1,2})\b/g)) {
      const dia = Number(d), mm = Number(mes);
      if (dia >= 1 && dia <= 31 && mm >= 1 && mm <= 12) {
        let ano = Number(base.slice(0, 4));
        if (mm < Number(base.slice(5, 7)) - 6) ano += 1; // dezembro → janeiro
        out.push(`${ano}-${String(mm).padStart(2, "0")}-${String(dia).padStart(2, "0")}`);
      }
    }
    const n = ` ${normalizarTexto(cru)} `;
    if (/ depois de (amanha|amnh|amh) /.test(n)) out.push(somar(base, 2));
    // "pra manhã", "para a manhã" = amanhã (erro de escrita comum); "de manhã" é o turno, não o dia (issue #419)
    else if (/ (amanha|amnh|amh|amanhan) /.test(n) || / (pra|pro|para|p) (a )?manha /.test(n)) out.push(somar(base, 1));
    // "agora à tarde", "essa tarde", "hoje à tarde" = hoje
    if (/ (hoje|hj|agora a tarde|agora de tarde|agora tarde|essa tarde|esta tarde|nessa tarde|agora pela manha) /.test(n)) out.push(base);
    for (const [, d] of n.matchAll(/ dia (\d{1,2}) /g)) {
      const dia = Number(d);
      if (dia < 1 || dia > 31) continue;
      let [ano, mm] = [Number(base.slice(0, 4)), Number(base.slice(5, 7))];
      if (dia < Number(base.slice(8, 10))) {
        mm += 1;
        if (mm > 12) [ano, mm] = [ano + 1, 1];
      }
      out.push(`${ano}-${String(mm).padStart(2, "0")}-${String(dia).padStart(2, "0")}`);
    }
    for (const palavra of n.trim().split(" ")) {
      const alvo = SEMANA[palavra];
      if (alvo == null) continue;
      let falta = (alvo - diaDaSemana(base) + 7) % 7;
      if (falta === 0) falta = 7; // "sexta" dito numa sexta é a próxima; o mesmo dia é "hoje"
      out.push(somar(base, falta));
    }
  }
  return [...new Set(out)].sort();
}

// ---------------------------------------------------------------------------
// Quantidade
// ---------------------------------------------------------------------------

const NUMERO: Record<string, number> = {
  um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10,
};

/**
 * "duas passagens", "3 pessoas", "uma vaga". Números diferentes = null. A CORREÇÃO do cliente vence o que
 * ele disse antes (issue #504, caso a71f0cbb: "Pra 3 pessoas" e, horas depois, "Marca só uma tá" = 1).
 */
export function quantidadeEscrita(textos: string[]): number | null {
  let achados: number[] = [];
  for (const t of textos) {
    const n = ` ${normalizarTexto(t)} `;
    // "marca só uma", "só 2 passagens", "só uma tá" — nunca "só uma dúvida"
    const correcao =
      n.match(/ (?:marca|marque|reserva|reserve|coloca|bota|deixa|agenda|agende) (?:so|somente|apenas) (\d{1,2}|um|uma|dois|duas|tres|quatro|cinco) /) ??
      n.match(/ (?:so|somente|apenas) (\d{1,2}|um|uma|dois|duas|tres|quatro|cinco) (?:passage(?:m|ns)|pessoas?|vagas?|ta|ok|mesmo|por favor)? ?$/) ??
      n.match(/ (?:so|somente|apenas) (\d{1,2}|um|uma|dois|duas|tres|quatro|cinco) (?:passage(?:m|ns)|pessoas?|vagas?) /);
    if (correcao) {
      const q = correcao[1];
      const v = /^\d+$/.test(q) ? Number(q) : NUMERO[q];
      if (v >= 1 && v <= 31) {
        achados = [v];
        continue;
      }
    }
    // "um lugar perto do posto" não é quantidade: só passagem, pessoa, vaga, passageiro, adulto
    for (const [, q] of n.matchAll(/ (\d{1,2}|um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez) (passage(?:m|ns)|pessoas?|vagas?|passageiros?|adultos?) /g)) {
      const v = /^\d+$/.test(q) ? Number(q) : NUMERO[q];
      if (v >= 1 && v <= 31) achados.push(v);
    }
  }
  return unico(achados);
}

/** A partir desta idade a criança paga passagem inteira e ocupa vaga; antes, vai no colo (issue #506). */
const IDADE_QUE_PAGA = 6;

const RE_NUMERO = "\\d{1,2}|um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez";
const RE_ADULTOS_E_CRIANCAS = new RegExp(
  ` (${RE_NUMERO}) adultos? (?:e |mais |com )?(${RE_NUMERO}) (criancas?|bebes?|nenem|menor) `,
);
const valorDoNumero = (q: string) => (/^\d+$/.test(q) ? Number(q) : NUMERO[q]);

/**
 * "2 adultos e uma criança" + a idade ("3 anos", "bebê", "de colo") = quantas passagens são.
 * null = não dá para afirmar: sem adultos ou criança, idade não dita, ou o cliente falou em passagens,
 * vagas ou lugar para ela (aí vale o que ele escreveu).
 */
export function passagensComCrianca(
  textos: string[],
): { total: number; adultos: number; criancas: number; noColo: number } | null {
  const ns = textos.map((t) => ` ${normalizarTexto(t)} `);
  const pediuLugares = new RegExp(` (${RE_NUMERO}) (passage(?:m|ns)|vagas?|passageiros?|lugares|assentos?) `);
  if (ns.some((n) => pediuLugares.test(n))) return null;
  const achados = ns.map((n) => n.match(RE_ADULTOS_E_CRIANCAS));
  const onde = achados.findIndex(Boolean);
  const pedido = achados[onde];
  if (!pedido) return null;
  const adultos = valorDoNumero(pedido[1]);
  const criancas = valorDoNumero(pedido[2]);
  // escreveu de novo com outros números: mudou, não decide
  if (achados.some((a) => a && (valorDoNumero(a[1]) !== adultos || valorDoNumero(a[2]) !== criancas))) return null;
  // depois disso pediu lugar para a criança, ou respondeu só um número: quem decide é a conversa
  const depois = ns.slice(onde + 1);
  if (depois.some((n) => / (quero|queremos|prefiro|poltronas?|cadeiras?|assentos?|lugar|lugares|bancos?|pagar|pago) /.test(n))) return null;
  if (depois.some((n) => new RegExp(`^ ((so|as|sao|os) )?(${RE_NUMERO}) ((mesmo|mesma|so) )?$`).test(n))) return null;

  const idades: number[] = [];
  for (const n of ns) {
    for (const [, q, unidade] of n.matchAll(new RegExp(` (${RE_NUMERO}) (anos?|aninhos?|mes|meses|mesinhos) `, "g"))) {
      idades.push(unidade.startsWith("mes") ? 0 : valorDoNumero(q));
    }
  }
  const deColo = /bebe|nenem/.test(pedido[3]) || ns.some((n) => / de colo /.test(n));
  // várias crianças: só com a idade de cada uma
  if (criancas > 1 && idades.length < criancas) return null;
  let noColo: number;
  if (idades.length && idades.every((i) => i < IDADE_QUE_PAGA)) noColo = criancas;
  else if (idades.length && !deColo && idades.every((i) => i >= IDADE_QUE_PAGA && i < 18)) noColo = 0;
  else if (!idades.length && deColo && criancas === 1) noColo = 1;
  else return null;
  // no colo, no máximo uma por adulto
  if (noColo > adultos) return null;
  return { total: adultos + criancas - noColo, adultos, criancas, noColo };
}

// palavras de verdade com "pass" (o verbo passar em qualquer tempo, passagem, passageiro…); o resto é a
// quantidade estragada pela transcrição ("despassar" = "duas passagens")
const PALAVRA_COM_PASS =
  /^(re|ultra)?pass(a|o|e|ei|ou|am|em|as|es|ar|ara|aram|arei|aria|ariam|aremos|asse|assem|amos|ando|ado|ada|ados|adas|agem|agens|ageiro|ageiros|ageira|ageiras|aporte|arela|eio|eios|ear|eando)$|^(compasso|impasse)$/;

/**
 * O cliente FALOU a quantidade num áudio, mas a transcrição a estragou (issue #504, caso 6a90bb67: "eu quero
 * despassar daqui de Pirapemas pra Miranda" = duas passagens). Uma palavra com "pass" que não existe, dentro de
 * "[áudio: …]", sem nenhuma quantidade legível: não dá para saber quantas — o bot pergunta (dono, 24/11: sem
 * certeza, pergunta; nunca assume 1 nem tira do costume).
 */
export function quantidadeIncerta(textos: string[]): boolean {
  if (quantidadeEscrita(textos) != null) return false;
  const estragado = (t: string) => {
    const audio = String(t ?? "").match(/\[áudio:([^\]]*)\]?/i)?.[1];
    return !!audio && normalizarTexto(audio).split(/\s+/).some((p) => p.includes("pass") && !PALAVRA_COM_PASS.test(p));
  };
  const i = textos.findLastIndex(estragado);
  if (i === -1) return false;
  // respondeu depois só com o número ("duas", "2", "são 2"): a dúvida acabou
  return !textos.slice(i + 1).some((t) => /^(sao |e |somos )?(\d{1,2}|um|uma|dois|duas|tres|quatro|cinco|seis)( (pessoas?|passage(?:m|ns)|passageiros?|vagas?))?$/.test(normalizarTexto(t).trim()));
}

// ---------------------------------------------------------------------------
// Ponto de embarque (Ida) e bairro
// ---------------------------------------------------------------------------

/** rodoviária, retorno, Posto Carone, buscar em casa, Outros (aeroporto, BR). Vários = null. */
const RE_RETORNO_E_VIAGEM =
  / (e retorno|retorno (no|na|dia|em|segunda|terca|quarta|quinta|sexta|sabado|domingo|amanha|depois|semana|de manha|a tarde|pra|para)) /;

// "…, tá bom?", "né?", "certo?": confirmação no fim da frase, não pergunta (issue #591)
const RE_PERGUNTA_DE_CONFIRMACAO = /[,\s]*\b(?:t[aá] bom|n[eé]|certo|ok|viu|t[aá]|beleza|blz)\s*\?+/gi;

/** As frases que não são pergunta: "Tem vaga? Fico na rodoviária" → ["Fico na rodoviária"] (issue #591). */
function frasesSemPergunta(texto: string): string[] {
  return texto
    .replace(RE_PERGUNTA_DE_CONFIRMACAO, ".")
    .split(/(?<=[.!?\n])/)
    .filter((f) => !f.includes("?") && f.trim());
}

export function pontoEscrito(textos: string[], pontos: string[]): string | null {
  const achados: string[] = [];
  for (const t of textos.flatMap(frasesSemPergunta)) {
    // pergunta ("Desce na rodoviária ou na casa?") e fala de onde DESCE não dizem onde ele embarca (issue #401)
    const n = ` ${normalizarTexto(t)} `;
    if (/ (desco|desce|descer|desembarco|desembarque|me deixa|deixar|deixa) /.test(n)) continue;
    // "Ficar no retorno do Tirirical" / "Até no retorno" é onde DESCE; "fico esperando no retorno" é onde embarca (issue #454)
    if (/ (ficar|fico|fica|ficarei|ficaremos|ficamos|ficam|ate (o|a|no|na|ao)) /.test(n) && !/ (esper|aguard)\w* /.test(n)) continue;
    // "De Pirapemas a São Luís! Ficaremos no retorno": indo PARA São Luís, o ponto é onde desce (issue #419)
    if (origemEscrita(t)?.sentido === "volta" || RE_IR_PARA_SAO_LUIS.test(n)) continue;
    // "pra São Luís no retorno" / "até São Luís até o retorno": o Retorno é o destino, não o embarque (issue #556)
    if (/ (pra|para|ate) (sao luis|slz|s luis|sao luiz) (no|na|ate o) retorno /.test(n)) continue;
    if (/ (rodoviaria|rodovaria|rodoviria|rodov|terminal) /.test(n)) achados.push("rodoviaria");
    // "parada das vans" é o Retorno das Vans, não a rodoviária (dono, 11/11 — issue #333)
    // "e retorno segunda-feira de manhã" é a viagem de volta, não o ponto Retorno (issue #419)
    const retornoEhViagem = RE_RETORNO_E_VIAGEM.test(n);
    if ((!retornoEhViagem && / retorno /.test(n)) || / (parada|ponto) das? vans? /.test(n)) achados.push("retorno");
    // o Posto Carone voltou a ser ponto próprio (issue #486); sem ele na lista, é Outros como antes
    else if (/ carone /.test(n)) achados.push(pontos.includes("postocarone") ? "postocarone" : "outro");
    else if (/ (aeroporto|br) /.test(n)) achados.push("outro");
    // "estou em casa" no meio da conversa não é pedido de busca: só com buscar/pegar ou numa resposta curta
    const curta = n.trim().split(" ").length <= 5;
    if (/ (buscar|busca|pegar|pega|me pega|apanhar)( (em|na|la))? (casa|minha casa) /.test(n) || (curta && / em casa /.test(n))) {
      achados.push("busca");
    }
  }
  const ponto = unico(achados);
  return ponto && pontos.includes(ponto) ? ponto : null;
}

/**
 * Bairro da tabela que o cliente escreveu. Nome de duas palavras ou mais vale em
 * qualquer frase; de uma palavra só ("Turu"), só numa resposta curta — "rua do Turu"
 * não é o bairro Turu. Bairros diferentes = null.
 */
export function bairroEscrito<T extends { neighborhood: string }>(textos: string[], tabela: T[]): T | null {
  const achados: T[] = [];
  for (const t of textos) {
    const n = ` ${normalizarTexto(t)} `;
    const curta = n.trim().split(" ").length <= 4;
    let melhor: T | null = null;
    for (const b of tabela) {
      const nome = normalizarTexto(b.neighborhood);
      if (!nome || !n.includes(` ${nome} `)) continue;
      if (nome.split(" ").length < 2 && !curta) continue;
      if (!melhor || nome.length > normalizarTexto(melhor.neighborhood).length) melhor = b;
    }
    if (melhor) achados.push(melhor);
  }
  const nomes = [...new Set(achados.map((b) => b.neighborhood))];
  return nomes.length === 1 ? achados[0] : null;
}

// ---------------------------------------------------------------------------
// Conferência do pedido
// ---------------------------------------------------------------------------

export type CamposDoPedido = {
  tipo?: string | null;
  data?: string | null;
  direcao?: string | null;
  ponto?: string | null;
  bairro?: string | null;
  quantidade?: number | null;
  duvida?: string | null;
};

/**
 * Completa o que a IA deixou vazio com o que o cliente escreveu e avisa o que não
 * bate. `pedidosNoSentido`: quantos pedidos a IA leu (dois passageiros = dois pedidos;
 * a quantidade dita vale para o total, então só completa quando há um pedido só).
 */
export function conferirPeloCliente<P extends CamposDoPedido>(
  p: P,
  mensagens: MensagemDoCliente[],
  ctx: {
    hoje: string;
    pontosIda: string[];
    bairros: { neighborhood: string }[];
    pedidosLidos: number;
    /** origem do trecho (escrita ou confirmada com a equipe): decide o sentido (issues #406 e #407) */
    origem?: OrigemDoTrecho | null;
    /** sentido escrito pela equipe na marca do Agendado (issue #420): vence o do cliente */
    sentidoDaEquipe?: "ida" | "volta" | null;
  },
): { pedido: P; completados: string[]; avisos: string[] } {
  const textos = mensagens.map((m) => m.texto);
  const pedido = { ...p };
  const completados: string[] = [];
  const avisos: string[] = [];
  if (pedido.tipo === "encomenda") return { pedido, completados, avisos };

  // só o que foi escrito no pedido daquele dia: o trecho de ontem era de outra viagem (issue #419)
  const sentido = ctx.sentidoDaEquipe ?? ctx.origem?.sentido ?? sentidoEscrito(falasDoDia(mensagens, p.data).map((m) => m.texto));
  if (!pedido.direcao && sentido) {
    pedido.direcao = sentido;
    completados.push(`sentido ${sentido}`);
  } else if (pedido.direcao && sentido && pedido.direcao !== sentido && ctx.pedidosLidos === 1) {
    avisos.push(`o cliente escreveu ${sentido === "volta" ? "Volta (pra São Luís)" : "Ida (saindo de São Luís)"}`);
  }

  const datas = datasEscritas(semFalaDeEncomenda(mensagens)).filter((d) => d >= ctx.hoje);
  if (!pedido.data && datas.length === 1) {
    pedido.data = datas[0];
    completados.push(`dia ${datas[0].split("-").reverse().slice(0, 2).join("/")}`);
  } else if (pedido.data && datas.length && !datas.includes(pedido.data)) {
    avisos.push(`o cliente escreveu o dia ${datas.map((d) => d.split("-").reverse().slice(0, 2).join("/")).join(" ou ")}`);
  }

  // "2 adultos e uma criança", "3 anos": a criança vai no colo (issue #506)
  const comCrianca = ctx.pedidosLidos === 1 ? passagensComCrianca(textos) : null;
  if (comCrianca && pedido.quantidade !== comCrianca.total) {
    pedido.quantidade = comCrianca.total;
    completados.push(`${comCrianca.total} passagem(ns), ${comCrianca.noColo} criança(s) no colo`);
  }
  if (comCrianca?.noColo) {
    const aviso = comCrianca.noColo === 1 ? "Com criança de até 5 anos no colo." : `Com ${comCrianca.noColo} crianças de até 5 anos no colo.`;
    pedido.duvida = [pedido.duvida, aviso].filter(Boolean).join(" ");
  }
  const q = comCrianca ? null : quantidadeEscrita(textos);
  if (q != null && ctx.pedidosLidos === 1) {
    if (!pedido.quantidade) {
      pedido.quantidade = q;
      completados.push(`${q} passagem(ns)`);
    } else if (pedido.quantidade !== q) {
      avisos.push(`o cliente escreveu ${q} passagem(ns)`);
    }
  }

  if ((pedido.direcao ?? "") === "ida") {
    const ponto = pontoEscrito(textos, ctx.pontosIda);
    if (!pedido.ponto && ponto) {
      pedido.ponto = ponto;
      completados.push(`ponto ${ponto}`);
    } else if (pedido.ponto && ponto && pedido.ponto !== ponto && ctx.pedidosLidos === 1) {
      avisos.push(`o cliente escreveu o embarque ${ponto}`);
    }
    const bairro = bairroEscrito(textos, ctx.bairros);
    if (bairro && (pedido.ponto === "busca" || !pedido.ponto)) {
      if (!pedido.bairro) {
        pedido.bairro = bairro.neighborhood;
        completados.push(`bairro ${bairro.neighborhood}`);
      } else if (normalizarTexto(pedido.bairro) !== normalizarTexto(bairro.neighborhood) && ctx.pedidosLidos === 1) {
        avisos.push(`o cliente escreveu o bairro ${bairro.neighborhood}`);
      }
    }
  }

  const notas = [
    completados.length ? `Completado pelo que o cliente escreveu: ${completados.join(", ")}.` : "",
    avisos.length ? `Conferir: ${avisos.join("; ")}.` : "",
  ].filter(Boolean).join(" ");
  if (notas) pedido.duvida = [pedido.duvida, notas].filter(Boolean).join(" ").slice(0, 400);
  return { pedido, completados, avisos };
}

// ---------------------------------------------------------------------------
// Conferência final (issue #309)
// ---------------------------------------------------------------------------

const ddmm = (d: string) => d.split("-").reverse().slice(0, 2).join("/");

/**
 * A ÚLTIMA trava, com a reserva PRONTA (depois de todas as regras que mexem nela:
 * troca de dia, bairro, cidade, costume): ainda bate com o que o cliente escreveu?
 * Devolve o que não bate; vazio = pode gravar. Pega o erro de qualquer regra,
 * inclusive das que ainda vão ser criadas. Só compara o que o cliente escreveu de
 * forma clara; o que ele não escreveu não conta contra.
 */
export function conferenciaFinal(
  r: {
    type?: string | null;
    trip_date: string;
    direction: string;
    quantity?: number | null;
    route_point_code?: string | null;
    pickup_neighborhood?: string | null;
  },
  mensagens: MensagemDoCliente[],
  ctx: {
    hoje: string;
    pedidosLidos: number;
    cidadeEscrita?: string | null;
    /** datas de perguntas da equipe que o cliente confirmou ("A ida é sábado, certo?" → "Isso") — issue #335 */
    datasConfirmadas?: string[];
    /** origem do trecho: decide o sentido; "pra Cantanhede" de quem sai de Pirapemas não contradiz (issues #406 e #407) */
    origem?: OrigemDoTrecho | null;
    /** sentido escrito pela equipe na marca do Agendado (issue #420): vence o do cliente */
    sentidoDaEquipe?: "ida" | "volta" | null;
  },
): string[] {
  if (r.type === "encomenda") return [];
  const textos = mensagens.map((m) => m.texto);
  if (ctx.origem?.sentido === "volta") ctx = { ...ctx, cidadeEscrita: pontoDaVoltaPelaOrigem(ctx.origem.de) };
  const naoBate: string[] = [];

  const datas = [...new Set([...datasEscritas(semFalaDeEncomenda(mensagens)), ...(ctx.datasConfirmadas ?? [])])]
    .filter((d) => d >= ctx.hoje)
    .sort();
  if (datas.length && !datas.includes(r.trip_date)) {
    naoBate.push(`o cliente escreveu o dia ${datas.map(ddmm).join(" ou ")} e a reserva ficou para ${ddmm(r.trip_date)}`);
  }

  const sentido = ctx.sentidoDaEquipe ?? ctx.origem?.sentido ?? sentidoEscrito(falasDoDia(mensagens, r.trip_date).map((m) => m.texto));
  if (sentido && ctx.pedidosLidos === 1 && sentido !== r.direction) {
    naoBate.push(`o cliente escreveu ${sentido === "volta" ? "Volta (pra São Luís)" : "Ida (saindo de São Luís)"} e a reserva ficou na ${r.direction === "volta" ? "Volta" : "Ida"}`);
  }
  // vários pedidos: viagem no sentido que o cliente NÃO pediu (e sem falar em volta) não entra calada (issue #351)
  // só valem as mensagens sem dia ou com o dia DESTA viagem ("de Pirapemas a São Luís… dia 15" é da do dia 15)
  const doDia = mensagens.filter((m) => {
    const ds = datasEscritas([m]);
    return !ds.length || ds.includes(r.trip_date);
  });
  const sentidoDoDia = ctx.sentidoDaEquipe ?? sentidoEscrito(doDia.map((m) => m.texto));
  if (sentidoDoDia && ctx.pedidosLidos > 1 && sentidoDoDia !== r.direction && !falouDasDuasViagens(textos)) {
    naoBate.push(`o cliente só pediu a ${sentidoDoDia === "volta" ? "Volta" : "Ida"}; a ${r.direction === "volta" ? "Volta" : "Ida"} não foi pedida`);
  }

  const q = passagensComCrianca(textos)?.total ?? quantidadeEscrita(textos);
  if (q != null && ctx.pedidosLidos === 1 && (r.quantity ?? 1) !== q) {
    naoBate.push(`o cliente escreveu ${q} passagem(ns) e a reserva ficou com ${r.quantity ?? 1}`);
  }

  // "Aguardo vcs no retorno": o Retorno das Vans é em São Luís — não é Volta (issue #419)
  if (r.direction === "volta" && pontoEscrito(falasDoDia(mensagens, r.trip_date).map((m) => m.texto), ["retorno"]) === "retorno") {
    naoBate.push("o cliente vai esperar no Retorno (São Luís) e a reserva ficou na Volta");
  }
  if (r.direction === "volta" && ctx.cidadeEscrita && r.route_point_code && r.route_point_code !== ctx.cidadeEscrita) {
    naoBate.push(`o cliente escreveu ${ctx.cidadeEscrita} e a Volta ficou saindo de ${r.route_point_code}`);
  }
  if (bairroSoComoNomeDeRua(r.pickup_neighborhood, textos)) {
    naoBate.push(`o cliente escreveu o bairro ${r.pickup_neighborhood} só como nome de rua`);
  }
  return naoBate;
}

// "R. Santa Fé, 100": o nome logo depois de rua/avenida/travessa é a rua, não o bairro (issue #587)
const RE_ANTES_DO_NOME_DA_RUA = / (?:rua|r|av|avenida|travessa|tv|alameda|estrada)(?: (?:da|de|do|das|dos))?$/;

/** O bairro lido só aparece na conversa como nome de rua ("Rua Santa Fé")? Então não é o bairro (issue #587). */
export function bairroSoComoNomeDeRua(bairro: string | null | undefined, textos: string[]): boolean {
  const b = normalizarTexto(bairro ?? "");
  if (b.length < 3) return false;
  let vezes = 0;
  for (const t of textos) {
    const partes = ` ${normalizarTexto(t)} `.split(` ${b} `);
    for (const antes of partes.slice(0, -1)) {
      vezes++;
      if (!RE_ANTES_DO_NOME_DA_RUA.test(` ${antes.trim()}`)) return false;
    }
  }
  return vezes > 0;
}

// ---------------------------------------------------------------------------
// Pergunta da equipe → resposta do cliente (issue #320)
// ---------------------------------------------------------------------------

/** Mensagem do pedido com quem escreveu (cliente ou equipe). */
export type FalaDoPedido = { quem: string; texto: string; em: string };

const com = (t: string) => ` ${normalizarTexto(t)} `;
const PERGUNTA_DE_EMBARQUE =
  / (busc\w*|peg\w*|embarc\w*|aonde|onde (voce|vc|tu|a senhora|o senhor) (esta|ta|fica|mora|vai estar)|de onde) /;
const PERGUNTA_DE_DESEMBARQUE = / (desc\w*|desembarc\w*|deix\w*|destino|pra onde|para onde) /;
const FALA_DE_DESEMBARQUE = / (desco|desce|descer|deixa|deixar|me deixe|destino|desembarque|onde (?:voce |vc )?vai ficar|vou pra|vou para) /;
const SEM_SENTIDO = new Set(["a", "o", "as", "os", "da", "de", "do", "das", "dos", "na", "no", "nas", "nos", "em", "e", "pra", "para"]);
const nucleoDe = (t: string) =>
  normalizarTexto(t)
    .split(" ")
    .filter((p) => p && !SEM_SENTIDO.has(p))
    .join(" ");

/**
 * Sobre o que era a última pergunta da equipe antes da mensagem `i` do cliente:
 * embarque ("Te buscamos aonde?") ou desembarque ("Desce onde?"). Olha até 3 mensagens
 * da equipe em 30 min; confirmação sem assunto ("Na usina certo?") passa para a anterior.
 */
export function assuntoDaResposta(conversa: FalaDoPedido[], i: number): "embarque" | "desembarque" | null {
  let vistas = 0;
  const quando = Date.parse(conversa[i]?.em ?? "");
  for (let j = i - 1; j >= 0 && vistas < 3; j--) {
    const m = conversa[j];
    if (m.quem !== "equipe") continue;
    vistas++;
    if (Number.isFinite(quando) && quando - Date.parse(m.em) > 30 * 60 * 1000) break;
    if (!m.texto.includes("?")) continue;
    const t = com(m.texto);
    if (PERGUNTA_DE_DESEMBARQUE.test(t)) return "desembarque";
    if (PERGUNTA_DE_EMBARQUE.test(t)) return "embarque";
  }
  return null;
}

/**
 * O desembarque que o leitor gravou saiu de uma resposta do cliente a uma pergunta
 * sobre o EMBARQUE (e ele não falou em descer)? Então é embarque (issue #320).
 */
export function desembarqueEraEmbarque(desembarque: string | null | undefined, conversa: FalaDoPedido[]): boolean {
  const palavras = nucleoDe(String(desembarque ?? "")).split(" ").filter((p) => p.length >= 3);
  if (!palavras.length) return false;
  for (let i = conversa.length - 1; i >= 0; i--) {
    const m = conversa[i];
    if (m.quem !== "cliente") continue;
    const ditas = new Set(normalizarTexto(m.texto).split(" "));
    const iguais = palavras.filter((p) => ditas.has(p)).length;
    if (iguais / palavras.length < 0.6) continue;
    if (FALA_DE_DESEMBARQUE.test(com(m.texto))) return false;
    return assuntoDaResposta(conversa, i) === "embarque";
  }
  return false;
}

/**
 * Sugestões da equipe que o cliente recusou: "Na usina, certo?" → "Não". Devolve o
 * núcleo da sugestão ("usina"). "Sim"/"isso" confirma e não entra.
 */
export function sugestoesRecusadas(conversa: FalaDoPedido[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < conversa.length; i++) {
    const m = conversa[i];
    if (m.quem !== "equipe") continue;
    const s = m.texto.trim().match(/^(.{3,60}?)[,\s]*(certo|né|ne|correto|confere|isso|ok|é isso)\s*\?+\s*$/i);
    if (!s) continue;
    const nucleo = nucleoDe(s[1]);
    if (nucleo.length < 3) continue;
    for (let k = i + 1; k < conversa.length && k <= i + 4; k++) {
      const r = conversa[k];
      if (r.quem === "equipe") break;
      if (r.quem !== "cliente") continue;
      const t = normalizarTexto(r.texto);
      if (/^(sim|isso|certo|exato|correto|e sim|isso mesmo|ok)\b/.test(t)) break;
      if (/^(nao|n)\b/.test(t)) {
        out.push(nucleo);
        break;
      }
    }
  }
  return [...new Set(out)];
}

/** Tira do embarque os trechos (separados por vírgula) que são uma sugestão recusada. */
export function semSugestoesRecusadas(endereco: string, recusadas: string[]): { texto: string; tirou: string[] } {
  const tirou: string[] = [];
  const partes = endereco.split(/\s*,\s*/).filter((p) => {
    const n = nucleoDe(p);
    const recusada = recusadas.find((r) => n === r);
    if (recusada) tirou.push(p.trim());
    return !recusada;
  });
  return { texto: partes.join(", ").trim(), tirou };
}

// ---------------------------------------------------------------------------
// Datas confirmadas e dia sem pedido (issue #335)
// ---------------------------------------------------------------------------

const RESPOSTA_SIM = /^(sim|isso|certo|exato|correto|isso mesmo|e isso|pode ser|pode|ok|blz|beleza|s)\b/;

/**
 * Datas de uma pergunta da equipe que o cliente confirmou: "A ida será no sábado,
 * certo?" → "Isso" vale como se ele tivesse escrito "sábado". Conta do dia da pergunta.
 */
export function datasConfirmadas(falas: FalaDoPedido[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < falas.length; i++) {
    const m = falas[i];
    if (m.quem !== "equipe" || !m.texto.includes("?")) continue;
    const ds = datasEscritas([{ texto: m.texto, em: m.em }]);
    if (!ds.length) continue;
    for (let k = i + 1; k < falas.length && k <= i + 3; k++) {
      const r = falas[k];
      if (r.quem === "equipe") break;
      if (r.quem !== "cliente") continue;
      if (RESPOSTA_SIM.test(normalizarTexto(r.texto))) out.push(...ds);
      break;
    }
  }
  return [...new Set(out)].sort();
}

/**
 * Dias que o cliente pediu (escreveu ou confirmou) e que não viraram pedido lido nem
 * reserva: a leitura deixou um pedido de fora (issue #335).
 */
export function datasSemPedido(
  datasDoCliente: string[],
  datasDosPedidos: (string | null | undefined)[],
  datasJaReservadas: string[],
  hoje: string,
): string[] {
  const cobertas = new Set([...datasDosPedidos.filter(Boolean) as string[], ...datasJaReservadas]);
  return [...new Set(datasDoCliente)].filter((d) => d >= hoje && !cobertas.has(d)).sort();
}

const RE_PEDE_RESERVA =
  / (quero|queria|quer|preciso|marca|marque|marcar|marcada|reserva|reserve|reservar|agenda|agende|agendar|deixa|deixe|deixar|guarda|guarde|guardar|vou|vamos|iremos|passagem para|passagem pra) /;

/**
 * Dias que o cliente só PERGUNTOU e trocou por outro (issue #521): "Tem vaga pra hoje?" → "Só pra amanhã" →
 * "Marca uma pra amanhã". Conta só quando TODAS as mensagens com aquele dia são pergunta sem pedido, nenhuma
 * traz um dia já lido, e depois delas o cliente escreveu um dia que virou pedido.
 */
export function diasSoPerguntados(mensagens: MensagemDoCliente[], datasLidas: (string | null | undefined)[]): string[] {
  const lidas = new Set(datasLidas.filter(Boolean) as string[]);
  if (!lidas.size) return [];
  const linhas = mensagens.map((m, i) => ({ i, datas: datasEscritas([m]), texto: String(m.texto ?? "") }));
  const dias = [...new Set(linhas.flatMap((l) => l.datas))].filter((d) => !lidas.has(d));
  return dias.filter((d) => {
    const com = linhas.filter((l) => l.datas.includes(d));
    const soPergunta = com.every(
      (l) => l.texto.includes("?") && !RE_PEDE_RESERVA.test(` ${normalizarTexto(l.texto)} `) && !l.datas.some((x) => lidas.has(x)),
    );
    const ultima = com[com.length - 1].i;
    return soPergunta && linhas.some((l) => l.i > ultima && l.datas.some((x) => lidas.has(x)));
  });
}

const PROVA_DE_ENCOMENDA =
  / (?:encomend[a-z]*|entreg[a-z]*|despach[a-z]*|pacotes?|caixas?|caixinhas?|documentos?|identidade|mercadorias?|fretes?|remedios?|medicac[a-z]*|medicamentos?|sacolas?|sacolinhas?|envelopes?|pecas?|volumes?|envi(?:ar|o|e|ei|ando)|(?:mandar|manda|levar|leva|leve|trazer|traz|traga|buscar|pegar|pega|deixar|deixa) (?:um|uma|uns|umas|meu|minha|esse|essa|isso|o|a|os|as)) /;
const PEDE_PASSAGEM = / (?:passag[a-z]*|pasag[a-z]*|passaj[a-z]*|pesag[a-z]*|pessag[a-z]*|vagas?|lugar|lugares|poltronas?|viajar|vou viajar|me buscar|lhe buscar|te buscar) /;

/**
 * Encomenda lida sem nenhuma palavra de encomenda, num pedido de passagem ("marcar uma pesagem pra sexta"), é
 * passagem (issue #531). Com qualquer sinal de encomenda na conversa, a leitura fica como está.
 */
export function passagemSemProvaDeEncomenda<P extends { tipo?: string; duvida?: string | null }>(
  pedidos: P[],
  falas: { quem: string; texto: string }[],
): P[] {
  if (!pedidos.some((p) => p.tipo === "encomenda")) return pedidos;
  const textos = falas.map((f) => ` ${normalizarTexto(f.texto)} `);
  if (textos.some((t) => PROVA_DE_ENCOMENDA.test(t)) || !textos.some((t) => PEDE_PASSAGEM.test(t))) return pedidos;
  return pedidos.map((p) => (p.tipo === "encomenda" ? { ...p, tipo: "passagem", duvida: ["Pedido de passagem (nada de encomenda na conversa)."].join(" ") } : p));
}

const MAIS_DE_UM = / (?:eu e|nos dois|nos duas|a gente|eu tambem|tambem vou|comigo|mais (?:um|uma|duas|dois)|outra|outro|duas|dois|tres|2|3|4|5|casal|somos|vamos|iremos) /;

/**
 * "Tem vaga amanhã?" → "É pra meu filho, ele vai pro retorno" lido como DUAS passagens iguais (a de quem escreve e a
 * do filho) é uma só (issue #531, caso 14e37153): mesma viagem e ponto, 1 passagem cada, sem telefone de outra pessoa
 * e sem nada na conversa que diga que vai mais de um.
 */
export function umPassageiroSo<P extends PedidoDoPar & { quantidade?: number | null; passageiro_telefone?: string | null }>(
  pedidos: P[],
  textos: string[],
): P[] {
  const t = textos.map((x) => ` ${normalizarTexto(x)} `);
  const soPraOutro = quantidadeEscrita(textos) == null && !t.some((x) => MAIS_DE_UM.test(x)) && t.some((x) => / (?:pra|para|pro) (?:o |a )?(?:meu|minha) /.test(x));
  // a mesma leitura às vezes vem como UM pedido de 2 passagens
  if (pedidos.length === 1 && soPraOutro && Number(pedidos[0].quantidade ?? 1) === 2 && (pedidos[0].tipo ?? "passagem") === "passagem") {
    return [{ ...pedidos[0], quantidade: 1 }];
  }
  if (pedidos.length !== 2) return pedidos;
  const [a, b] = pedidos;
  const iguais = a.data === b.data && a.direcao === b.direcao && (a.ponto ?? null) === (b.ponto ?? null) &&
    normalizarTexto(a.endereco ?? "") === normalizarTexto(b.endereco ?? "") && (a.tipo ?? "passagem") === (b.tipo ?? "passagem") && (a.tipo ?? "passagem") === "passagem";
  // um deles sem embarque nenhum ("busca" sem endereço): é o de quem só perguntou
  const semEmbarque = (x: P) => !x.endereco && !x.bairro && ["", "busca", "outro"].includes(String(x.ponto ?? ""));
  const mesmaViagem = a.data === b.data && a.direcao === b.direcao && (a.tipo ?? "passagem") === "passagem" && (b.tipo ?? "passagem") === "passagem";
  if (soPraOutro && mesmaViagem && !a.passageiro_telefone && !b.passageiro_telefone && semEmbarque(a) !== semEmbarque(b)) {
    return [{ ...(semEmbarque(a) ? b : a), quantidade: 1 }];
  }
  if (!iguais || Number(a.quantidade ?? 1) !== 1 || Number(b.quantidade ?? 1) !== 1 || a.passageiro_telefone || b.passageiro_telefone) return pedidos;
  return soPraOutro ? [b] : pedidos;
}

// ---------------------------------------------------------------------------
// Travas pós-leitura do Agendado (issue #545): só BARRAM (nota/pendência), nunca criam nem liberam reserva
// ---------------------------------------------------------------------------

// "me deixa no X" / "deixar em X" diz onde desce; "deixa uma vaga" não (simulação 29/11)
const FALOU_ONDE_DESCE = / (desco|desce|descer|descendo|desembarc\w*|destino|fico|ficar|me deix\w*|deix(?:a|ar|e) (?:em|no|na|ali|la)) /;

/**
 * Volta com "busca"/"buscar" no desembarque sem o cliente dizer onde desce: "me buscar por último na
 * agência do BB" é nota do EMBARQUE, não o desembarque. Devolve o motivo ou null.
 */
export function buscaNoDesembarqueDaVolta(r: { direction: string; dropoff_location?: string | null }, textosDoCliente: string[]): string | null {
  if (r.direction !== "volta" || !/ busc\w* /.test(com(r.dropoff_location ?? ""))) return null;
  if (textosDoCliente.some((t) => FALOU_ONDE_DESCE.test(com(t)))) return null;
  return `o desembarque da Volta ("${r.dropoff_location}") fala em buscar e o cliente não disse onde desce: é nota do embarque`;
}

const semAcento = (t: string) => t.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
// "embarque: rua X" / "Desembarque: no retorno" / "endereço de embarque: …", até a próxima linha ou o próximo rótulo
const RE_ROTULO = /(?:^|[^a-z])(des)?embarque\s*[:=]\s*(.+?)(?=(?:(?:endereco|local|ponto) de )?(?:des)?embarque\s*[:=]|\n|$)/g;

/** As palavras (3+ letras) do texto rotulado estão no campo lido? (60%, como em desembarqueEraEmbarque) */
function cobre(rotulo: string, campo: string | null | undefined): boolean {
  const palavras = nucleoDe(rotulo).split(" ").filter((p) => p.length >= 3);
  if (!palavras.length) return false;
  const ditas = new Set(normalizarTexto(campo ?? "").split(" "));
  return palavras.filter((p) => ditas.has(p)).length / palavras.length >= 0.6;
}

/**
 * O rótulo escrito pelo cliente vence a leitura: "embarque: X" lido como desembarque (ou o contrário)
 * barra; "desembarque: no retorno" (São Luís) é Volta — numa Ida, barra. Devolve o motivo ou null.
 */
export function rotuloContraALeitura(
  r: { direction: string; pickup_detail?: string | null; pickup_neighborhood?: string | null; dropoff_location?: string | null },
  textosDoCliente: string[],
  /** a mesma leitura também tem um pedido de Volta: "desembarque: São Luís" pode ser dela */
  leituraTemVolta = false,
): string | null {
  const embarque = [r.pickup_detail, r.pickup_neighborhood].filter(Boolean).join(" ");
  for (const t of textosDoCliente) {
    for (const m of semAcento(String(t ?? "")).matchAll(RE_ROTULO)) {
      const desce = !!m[1];
      const escrito = m[2].replace(/\b(?:endereco|local|ponto) de\s*$/, "").replace(/[\s,.;-]+$/, "").trim();
      if (!escrito) continue;
      // com ida E volta na conversa, o rótulo pode ser da Volta: não barra a Ida por ele
      const daVolta = leituraTemVolta || / volta /.test(com(String(t ?? "")));
      if (desce && r.direction === "ida" && !daVolta && / (retorno|sao luis|slz|aeroporto) /.test(com(escrito))) {
        return `o cliente escreveu "desembarque: ${escrito}" (São Luís): é Volta, e a reserva está na Ida`;
      }
      if (!desce && cobre(escrito, r.dropoff_location) && !cobre(escrito, embarque)) {
        return `o cliente escreveu "embarque: ${escrito}" e a leitura pôs no desembarque`;
      }
      if (desce && cobre(escrito, embarque) && !cobre(escrito, r.dropoff_location)) {
        return `o cliente escreveu "desembarque: ${escrito}" e a leitura pôs no embarque`;
      }
    }
  }
  return null;
}

const RE_CARD = /\[contato compartilhado:[^\]]*?(\d{8,13})\]/g;
const RE_PRA_MIM_E = / (?:pra|para) mim e (?:pra|para|pro|o|a|minha|meu) /;
// do nome da rua até o primeiro número (sem dígitos no meio): "rua a esquina com rua b 10" é UMA
const RUA_COM_NUMERO = / (?:rua|avenida|av|travessa|trav|tv) [a-z ]*?\d+/g;

/**
 * Uma reserva por passageiro: N ≥ 2 cards de contato (mais quem escreve, se disse "pra mim e…") e a leitura
 * fez menos passageiros que isso, ou juntou numa reserva de N passagens vários endereços ("Rua A …; Rua B …").
 */
export function umaReservaPorPassageiro(
  pedidos: { tipo?: string | null; passageiro_telefone?: string | null }[],
  r: { quantity?: number | null; pickup_detail?: string | null },
  textosDoCliente: string[],
): string | null {
  const ns = textosDoCliente.map(com);
  const cards = new Set(textosDoCliente.flatMap((t) => [...String(t ?? "").matchAll(RE_CARD)].map((m) => m[1].slice(-8))));
  const praMim = ns.some((n) => RE_PRA_MIM_E.test(n));
  const passageiros = cards.size ? cards.size + (praMim ? 1 : 0) : 0;
  const passagens = pedidos.filter((p) => (p.tipo ?? "passagem") === "passagem");
  const lidos = new Set(
    passagens.map((p) => (p.passageiro_telefone ? String(p.passageiro_telefone).replace(/\D/g, "").slice(-8) : "quem_escreve")),
  ).size;
  if (passageiros >= 2 && lidos < passageiros) {
    return `o cliente mandou ${passageiros} passageiros e a leitura fez ${lidos}: uma reserva por passageiro`;
  }
  // UM card de outra pessoa e a reserva ficou no nome de quem escreve: a viagem pode ser do contato (simulação 29/11)
  if (cards.size === 1 && !praMim && passagens.length && passagens.every((p) => !p.passageiro_telefone)) {
    return "o cliente mandou o contato de outra pessoa e a reserva ficou no nome de quem escreve: confira com o card";
  }
  // endereços distintos = ruas com número cada ("Rua A 1; Rua B 2"); "/" e "esquina com Rua B" não contam
  const variosEnderecos = (com(r.pickup_detail ?? "").match(RUA_COM_NUMERO)?.length ?? 0) >= 2;
  if ((r.quantity ?? 1) >= 2 && (passageiros >= 2 || praMim) && variosEnderecos) {
    return `${r.quantity} passagens com vários endereços juntos ("${r.pickup_detail}"): uma reserva por passageiro`;
  }
  return null;
}

/**
 * O sentido de uma pergunta da equipe que o cliente confirmou ("A Volta é amanhã, certo?" → "Sim"):
 * vale como fala de pedido do cliente. Sentidos diferentes = null.
 */
export function sentidoConfirmado(falas: FalaDoPedido[]): "ida" | "volta" | null {
  const out: ("ida" | "volta")[] = [];
  for (let i = 0; i < falas.length; i++) {
    const m = falas[i];
    if (m.quem !== "equipe" || !m.texto.includes("?")) continue;
    const s = sentidoEscrito([m.texto]);
    if (!s) continue;
    for (let k = i + 1; k < falas.length && k <= i + 3; k++) {
      const r = falas[k];
      if (r.quem === "equipe") break;
      if (r.quem !== "cliente") continue;
      if (RESPOSTA_SIM.test(normalizarTexto(r.texto))) out.push(s);
      break;
    }
  }
  return unico(out);
}

const RE_CIDADE_PERGUNTADA = / (?:(pirapemas|cantanhede) (?:certo|ne|correto|ok)|e (?:em|de|pra|para) (pirapemas|cantanhede)) /;

/**
 * A cidade de uma pergunta da equipe que o cliente confirmou ("Pirapemas, certo?" / "É em Cantanhede?" → "Sim"),
 * no molde de `sentidoConfirmado` (issue #556). Cidades diferentes = null.
 */
export function cidadeConfirmada(falas: FalaDoPedido[]): "pirapemas" | "cantanhede" | null {
  const out: ("pirapemas" | "cantanhede")[] = [];
  for (let i = 0; i < falas.length; i++) {
    const m = falas[i];
    if (m.quem !== "equipe" || !m.texto.includes("?")) continue;
    const achou = ` ${normalizarTexto(m.texto)} `.match(RE_CIDADE_PERGUNTADA);
    const cidade = (achou?.[1] ?? achou?.[2]) as "pirapemas" | "cantanhede" | undefined;
    if (!cidade) continue;
    for (let k = i + 1; k < falas.length && k <= i + 3; k++) {
      const r = falas[k];
      if (r.quem === "equipe") break;
      if (r.quem !== "cliente") continue;
      if (RESPOSTA_SIM.test(normalizarTexto(r.texto))) out.push(cidade);
      break;
    }
  }
  return unico(out);
}

// "Você se refere ao Retorno?", "É na rodoviária?" — "retorno do <lugar>" é local da BR, não o ponto
const RE_PONTO_PERGUNTADO = / (retorno|rodoviaria)(?! d[aeo] (?!vans ))/;

/**
 * O ponto fixo de uma pergunta da equipe que o cliente confirmou ("Você se refere ao Retorno?" → "Sim!"),
 * no molde de `cidadeConfirmada` (simulação 29/11, caso "Duas reservas!"). Pontos diferentes = null.
 */
export function pontoConfirmado(falas: FalaDoPedido[]): "retorno" | "rodoviaria" | null {
  const out: ("retorno" | "rodoviaria")[] = [];
  for (let i = 0; i < falas.length; i++) {
    const m = falas[i];
    if (m.quem !== "equipe" || !m.texto.includes("?")) continue;
    const ponto = ` ${normalizarTexto(m.texto)} `.match(RE_PONTO_PERGUNTADO)?.[1] as "retorno" | "rodoviaria" | undefined;
    if (!ponto) continue;
    for (let k = i + 1; k < falas.length && k <= i + 3; k++) {
      const r = falas[k];
      if (r.quem === "equipe") break;
      if (r.quem !== "cliente") continue;
      if (RESPOSTA_SIM.test(normalizarTexto(r.texto))) out.push(ponto);
      break;
    }
  }
  return unico(out);
}

// também na 3ª pessoa: "ela precisa estar lá segunda", "ele tem que estar", "ela tem consulta"
const RE_COMPROMISSO = / (?:precis[ao] (?:estar|chegar)|(?:tenho|tem) (?:que|de) (?:estar|chegar)|compromisso|consulta|audiencia|exame|entrevista|prova) /;
const RE_PEDIDO_DA_VIAGEM =
  / (?:passag\w*|vagas?|reserv\w*|marc\w*|agend\w*|guard\w*|viaj\w*|vou|ir|volto|voltar|quero|queria|busc\w*|peg\w*|embarc\w*|ida|volta) /;

/**
 * O dia só aparece em frase de compromisso ("preciso estar lá domingo", "tenho compromisso na segunda"),
 * sem pedido daquele dia: o dia do compromisso não é o da viagem.
 */
export function diaSoDeCompromisso(mensagens: MensagemDoCliente[], data: string | null | undefined): boolean {
  if (!data) return false;
  const doDia = mensagens.filter((m) => datasEscritas([m]).includes(data));
  return doDia.length > 0 && doDia.every((m) => {
    const n = com(m.texto);
    return RE_COMPROMISSO.test(n) && !RE_PEDIDO_DA_VIAGEM.test(n);
  });
}

// "Endereço a confirmar" / "<UNKNOWN>": a leitura não achou o lugar — numa viagem a mais, é viagem inventada
const RE_LUGAR_DESCONHECIDO = / (?:endereco a confirmar|unknown|a confirmar) /;
const RE_FALA_DE_IDA = / (?:ida|vou|ir|indo) /;
const RE_FALA_DE_VOLTA = / (?:volta|volto|voltar|voltando|retornar|retorno pra|retorno para) /;

/**
 * Só para o bot sozinho (issue #554, simulação 29/11): o dia e o sentido de cada viagem lançada precisam
 * aparecer em fala do cliente. Barra: dia fora dos que ele escreveu (ou confirmou), viagem a mais com o lugar
 * desconhecido, e ida+volta pedidas juntas lidas no mesmo sentido.
 * Devolve o motivo ou null.
 */
export function viagemSemPedidoDoCliente(
  r: { trip_date: string; direction: string; pickup_detail?: string | null; pickup_neighborhood?: string | null; dropoff_location?: string | null },
  viagens: { trip_date: string; direction: string }[],
  mensagens: MensagemDoCliente[],
  datasConfirmadasPeloCliente: string[] = [],
): string | null {
  const ddmm = r.trip_date.split("-").reverse().slice(0, 2).join("/");
  const nome = (d: string) => (d === "ida" ? "Ida" : "Volta");
  // sem dia escrito nem confirmado, é a próxima viagem ("tem vaga pra São Luís?"): quem confere é a conferência
  // final. Com dia escrito, o lançado tem de ser um deles. O sentido escrito ("vou voltar sexta" de quem está em
  // São Luís) é ambíguo demais para barrar sozinho (simulação 29/11): só nas viagens a mais, abaixo.
  const dias = [...datasEscritas(mensagens), ...datasConfirmadasPeloCliente];
  if (dias.length && !dias.includes(r.trip_date)) return `o dia ${ddmm} não aparece em nenhuma fala do cliente`;
  if (viagens.length < 2) return null;
  const ns = mensagens.map((m) => com(m.texto));
  const pediuOsDois = ns.some((n) => RE_FALA_DE_IDA.test(n)) && ns.some((n) => RE_FALA_DE_VOLTA.test(n));
  // mesmo com "volto no sábado" escrito, viagem a mais sem lugar fica com a equipe ("vou cantar" também é "vou")
  if (RE_LUGAR_DESCONHECIDO.test(com([r.pickup_detail, r.pickup_neighborhood, r.dropoff_location].filter(Boolean).join(" ")))) {
    return `viagem a mais (${nome(r.direction)} ${ddmm}) com o lugar desconhecido: o cliente não pediu`;
  }
  const diasLidos = new Set(viagens.map((v) => v.trip_date));
  const sentidos = new Set(viagens.map((v) => v.direction));
  if (pediuOsDois && diasLidos.size >= 2 && sentidos.size === 1) {
    return `o cliente pediu ida e volta e a leitura pôs as ${viagens.length} viagens na ${nome(r.direction)}`;
  }
  return null;
}

/** Código da pendência de `viagemSemPedidoDoCliente` quando a leitura inventou uma viagem (lugar desconhecido). */
export function codigoDaViagemSemPedido(motivo: string): "viagem_a_mais" | "conferir" {
  return /^viagem a mais /.test(motivo) ? "viagem_a_mais" : "conferir";
}

/**
 * Viagem a mais inventada pela leitura (issue #556): a leitura inteira fica suspeita, então nenhuma viagem da
 * conversa lança sozinha. Devolve a pendência a pôr nas outras, ou null. Os outros motivos seguem por viagem.
 */
export function pendenciaDaConversaToda<P extends { codigo: string }>(pendencias: (P | null | undefined)[]): P | null {
  return pendencias.find((p) => p?.codigo === "viagem_a_mais") ?? null;
}
