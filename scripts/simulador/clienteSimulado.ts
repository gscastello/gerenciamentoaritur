// scripts/simulador/clienteSimulado.ts
//
// O PASSAGEIRO do simulador: quando o atendente faz uma pergunta nova e acabaram as mensagens reais do caso, responde
// SEM IA paga e SEM inventar: só o que o gabarito do caso (bot_casos.esperado) sabe e só o que foi perguntado, em
// linguagem curta de cliente. Se a pergunta toca algo que o gabarito não cobre (ou é ambígua, com várias viagens
// diferentes), devolve null e o atendente do simulador responde o texto fixo (ou o passageiro-agente, ver atender.ts).
// Puro: sem rede, sem Deno.env. A nota do caso continua vindo de provaPura.compararProva, nunca daqui.

export type Gabarito = {
  type?: string | null;
  trip_date?: string | null;
  direction?: string | null;
  route_point_code?: string | null;
  quantity?: number | null;
  pickup_neighborhood?: string | null;
  pickup_detail?: string | null;
};

// shortcut: o assunto da pergunta sai de palavras da fala DO ATENDENTE (não do cliente); se errar, vira null/agente.
const PERGUNTAS: { campo: "quantidade" | "dia" | "sentido" | "local" | "embarque" | "bairro"; re: RegExp }[] = [
  { campo: "quantidade", re: /\b(quantas?|quantos?|quantidade)\b/i },
  { campo: "dia", re: /\b(que dia|qual dia|qual (a )?data|para quando|pra quando|dia da viagem|outro dia)\b|\b(para|pra|de) (hoje|amanh[ãa])|\d\d\/\d\d[^?]* ou /i },
  { campo: "sentido", re: /\b(ida ou (a )?volta|qual (é )?o sentido|sentido da viagem)\b/i },
  // de onde sai = ponto + endereço/bairro; "qual cidade" = só o ponto
  { campo: "local", re: /\b(de onde|onde (você |voce |vc )?(embarca|sai|pega|entra)|ponto de embarque|onde embarcar|bairro ou ponto|(sai|saem) d[aoe])\b/i },
  { campo: "embarque", re: /\b(qual cidade|em que cidade|me (diz|diga|fala|informa) a cidade|(est[aá]|fica) em [^?]+ ou )|(?:^|\s)(?:[eé]|s[aã]o|ficam?|est[aá]) em [^?]+ ou /i },
  { campo: "bairro", re: /\b(bairro|buscar em casa|endere[cç]o|fica n[ao] (?![^?]* ou ))/i },
];

/** Pergunta a cidade: "a cidade de cada endereço", "é em X ou em Y?". */
const PEDE_CIDADE = /\bcidade\b|(?:^|\s)(?:[eé]|s[aã]o|ficam?|est[aá]) (?:em|de) [^?.]+ ou /i;

/** As perguntas da fala do atendente: frases com "?", o "me diz a cidade" e o "me manda o telefone" (o resto é resumo e cumprimento). */
function perguntasDe(texto: string): string[] {
  return (texto.match(/[^?.!\n]+[?.!]?/g) ?? []).map((q) => q.trim()).filter((q) => q.endsWith("?") || /\bme (diz|diga|fala|informa)\b.*\bcidade\b/i.test(q) || /\bme (manda|passa|diz|diga|informa|confirma)\b.*\b(telefone|bairro)\b/i.test(q));
}

/** O atendente pede o sim sem "?": "Aguardo o seu sim para agendar". */
const PEDE_SIM = /\b(aguardo|aguardando|espero|esperando|s[oó] preciso d[oe]|me (diga|responda|mande))\b[^.!?\n]*\bsim\b/i;

/** A fala espera resposta do passageiro? Sem isso o simulador não o chama. */
export function esperaResposta(fala: string): boolean {
  return fala.includes("?") || PEDE_SIM.test(fala) || perguntasDe(fala).length > 0;
}

// "A Rua X é em Pirapemas?" (sim ou não): a cidade vem com maiúscula, para não pegar "é em frente à praça?"
const CONFERE_CIDADE = /(?:^|\s)(?:[eéÉ]|[Ff]icam?|[Ss][aã]o) em (?![^?]* ou )([A-ZÀ-Ú][^?,]*)[^?]*\?/;

const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
// "É esse domingo, dia 13 de dezembro?": conferência de uma data só (com "ou" é escolha)
const CONFERE_DIA = /(?:^|[\s,])(?:[eé]|seria) (?:n?ess[ea]|n?est[ea])\b(?![^?]* ou )[^?]*?(?:\bdia (\d{1,2})(?:\/(\d\d)| de ([a-zç]+))?|\b(\d\d)\/(\d\d))/i;

const ddmm = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const unico = <T>(xs: T[]): T | null => (xs.length && xs.every((x) => x === xs[0]) ? xs[0] : null);

/**
 * Resposta do cliente por regra, ou null (sem regra / dado que o gabarito não tem).
 * `nomeDoPonto`: código do ponto → nome falado ("pirapemas" → "Pirapemas").
 */
export function responderPorRegra(fala: string, esperado: Gabarito[], nomeDoPonto: (codigo: string) => string): string | null {
  const viagens = esperado.filter((e) => (e.type ?? "passagem") === "passagem");
  const qs = perguntasDe(fala);
  if (!viagens.length) return null;
  if (PEDE_SIM.test(fala)) return "Sim, pode confirmar.";
  // reservou e oferece a volta: "Reservado! ... Posso confirmar?"
  if (/^\W*reservad[oa]\b/i.test(fala) && /\bvolta\b/i.test(fala) && /\bposso confirmar\?\W*$/i.test(fala)) {
    return viagens.some((e) => e.direction === "volta") ? "Sim, pode confirmar." : "Não precisa";
  }
  if (!qs.length) return null;
  const citada = qs.map((q) => CONFERE_DIA.exec(q)).find(Boolean);
  if (citada) {
    const d = unico(viagens.map((e) => e.trip_date ?? null));
    if (!d) return null;
    const mes = citada[2] ?? citada[5] ?? (MESES.indexOf(citada[3]?.toLowerCase()) + 1 || null);
    const bate = Number(citada[1] ?? citada[4]) === Number(d.slice(8, 10)) && (!mes || Number(mes) === Number(d.slice(5, 7)));
    return bate ? "Sim" : `Não, dia ${ddmm(d)}`;
  }
  // telefone de cada passageiro (uma reserva por endereço): números INVENTADOS, só existem no simulador
  const enderecos = [...new Set(viagens.map((e) => e.pickup_detail).filter(Boolean))];
  if (enderecos.length > 1) {
    const fones = qs.some((q) => /telefone|n[uú]mero|contato/i.test(q))
      ? enderecos.map((e, i) => `${e}: 98 90000-000${i + 1}`).join("; ")
      : null;
    if (!qs.some((q) => PEDE_CIDADE.test(q))) {
      if (fones) return fones;
    } else {
      const pontos = viagens.map((e) => e.route_point_code ?? null);
      if (pontos.some((c) => !c)) return null;
      const n = viagens.length;
      const igual = unico(pontos);
      const cidades = igual
        ? `${["Os dois", "Os três", "Os quatro"][n - 2] ?? "Todos"} são em ${nomeDoPonto(igual)}`
        : [...new Set(viagens.map((e, i) => `${e.pickup_detail ?? `Endereço ${i + 1}`}: ${nomeDoPonto(pontos[i]!)}`))].join("; ");
      return fones ? `${cidades}. ${fones}` : cidades;
    }
  }
  const confere = qs.map((q) => CONFERE_CIDADE.exec(q)).find(Boolean);
  if (confere) {
    const c = unico(viagens.map((e) => e.route_point_code ?? null));
    if (!c) return null;
    return confere[1].toLowerCase().startsWith(nomeDoPonto(c).toLowerCase()) ? "Sim" : `Não, é em ${nomeDoPonto(c)}`;
  }
  const campos = new Set(PERGUNTAS.filter((p) => qs.some((q) => p.re.test(q))).map((p) => p.campo));
  if (!campos.size) return null;
  if (campos.has("local")) {
    campos.delete("embarque");
    campos.delete("bairro");
  }
  const partes: string[] = [];
  for (const campo of PERGUNTAS.map((p) => p.campo).filter((c) => campos.has(c))) {
    let v: string | null = null;
    if (campo === "quantidade") {
      const n = unico(viagens.map((e) => e.quantity ?? null));
      v = n ? `${n} ${n === 1 ? "passagem" : "passagens"}` : null;
    } else if (campo === "dia") {
      const d = unico(viagens.map((e) => e.trip_date ?? null));
      v = d ? `dia ${ddmm(d)}` : null;
      // duas viagens: só quando a pergunta fala das duas
      if (!v && /\bida\b/i.test(qs.join(" ")) && /\bvolta\b/i.test(qs.join(" "))) {
        const [ida, volta] = ["ida", "volta"].map((s) => unico(viagens.filter((e) => e.direction === s).map((e) => e.trip_date ?? null)));
        v = ida && volta ? `Ida dia ${ddmm(ida)} e Volta dia ${ddmm(volta)}` : null;
      }
    } else if (campo === "sentido") {
      const d = unico(viagens.map((e) => e.direction ?? null));
      v = d === "ida" ? "Ida" : d === "volta" ? "Volta" : null;
    } else if (campo === "local") {
      const c = unico(viagens.map((e) => e.route_point_code ?? null));
      const b = unico(viagens.map((e) => e.pickup_neighborhood ?? null));
      v = [c && nomeDoPonto(c), unico(viagens.map((e) => e.pickup_detail ?? null)), b && `bairro ${b}`].filter(Boolean).join(", ") || null;
    } else if (campo === "embarque") {
      const c = unico(viagens.map((e) => e.route_point_code ?? null));
      v = c ? nomeDoPonto(c) : null;
    } else {
      const b = unico(viagens.map((e) => e.pickup_neighborhood ?? null));
      v = [unico(viagens.map((e) => e.pickup_detail ?? null)), b && `bairro ${b}`].filter(Boolean).join(", ") || null;
    }
    if (!v) return null; // o gabarito não sabe: não inventa
    partes.push(v);
  }
  return partes.join(", ");
}

/** Já reservou uma viagem e o atendente pergunta se quer a outra que o caso espera ("e a volta de quinta, quer reservar?"). */
export function responderOutraViagem(fala: string, esperado: Gabarito[]): string | null {
  const viagens = esperado.filter((e) => (e.type ?? "passagem") === "passagem");
  const outra = perguntasDe(fala).map((q) => (/\b(volta|ida)\b/i.exec(q) && /\b(reserv|tamb[eé]m)/i.test(q) ? /\b(volta|ida)\b/i.exec(q)![1].toLowerCase() : null)).find(Boolean);
  const dela = outra ? viagens.find((e) => e.direction === outra) : null;
  return dela?.trip_date ? `Sim, quero a ${outra === "volta" ? "Volta" : "Ida"} dia ${ddmm(dela.trip_date)} também.` : null;
}
