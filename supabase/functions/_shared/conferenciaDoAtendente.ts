// supabase/functions/_shared/conferenciaDoAtendente.ts
//
// CONFERÊNCIA DO ATENDENTE antes de gravar (issue #649) — PURO, sem rede. Sem a marca "Agendado ☑️", ninguém da
// equipe conferiu o pedido: a IA leu, e aqui o código só CONFERE o que ela leu contra o que o cliente escreveu
// (as mesmas conferências do Agendado, `conferenciaFinal`) e contra o que a marca escondia: dia sem prova,
// quantidade sem número escrito, cidade da Volta não dita, mensagem ilegível (inclusive áudio sem transcrição), viagem
// de hoje que já saiu. Reprovou = o atendente PERGUNTA ao cliente; nunca grava, nunca troca calado. Sem regra de frase nova.
import {
  cidadeDoEnderecoEscrito,
  cidadeNaRespostaDoEndereco,
  conferenciaFinal,
  datasConfirmadas,
  datasEscritas,
  datasSemPedido,
  falasConfirmadas,
  diasSoPerguntados,
  embarqueNoInteriorEscrito,
  type FalaDoPedido,
  origemDoPedido,
  passagensComCrianca,
  pontoEscrito,
  pontoDaVoltaPelaOrigem,
  quantidadeEscrita,
  semFalaDeEncomenda,
  sentidoDoDiaEscrito,
} from "./pedidoDoCliente.ts";
import { bairroTemProva, CIDADES_DA_ROTA_FORA, CIDADES_DA_VOLTA, localDeOutros, JANELA_HORAS, outroPodeSerBusca, cidadeEscritaPeloCliente, ehMensagemIlegivel, SEPARA_PEDIDOS_MS, viagemDeHojeJaSaiu } from "./rascunhoPuro.ts";
import { PERGUNTA_ILEGIVEL } from "./pedidoPuro.ts";
import { bairroDaTabela, bairroPorApelido } from "./agentePuro.ts";
import { normalizarTexto, povoadoDoCaminho } from "./grafia.ts";
import { conferirProvas, type TrechoDeContexto } from "./provaPorCampoPura.ts";
import { reservasCitadas } from "./revisaoPura.ts";

export type PedidoAConferir = {
  data: string;
  direcao: "ida" | "volta";
  /** código do ponto de embarque */
  ponto: string;
  quantidade: number;
  desembarque?: string | null;
  /** busca em casa: o bairro lido */
  bairro?: string | null;
  /** o endereço de embarque lido */
  endereco?: string | null;
};
export type Conferido = { ok: true } | { ok: false; codigo: string; erro: string };

const ilegivel = (t: string) => ehMensagemIlegivel(t) || t.includes("�");
const ehCidadeDaVolta = (c: string | null | undefined) => (CIDADES_DA_VOLTA as readonly string[]).includes(String(c));

/** A cidade de embarque da Volta das reservas anteriores do cliente: uma só = o costume; nenhuma ou as duas = null. */
export function cidadeDeCostumeDaVolta(anteriores: { direction?: string | null; route_point_code?: string | null }[]): string | null {
  const cidades = new Set(anteriores.filter((r) => r.direction === "volta" && ehCidadeDaVolta(r.route_point_code)).map((r) => String(r.route_point_code)));
  return cidades.size === 1 ? [...cidades][0] : null;
}

/**
 * Sem a marca, o pedido atual é o trecho depois da última pausa longa da conversa (6 h, como a marca separa pedidos):
 * o "quero duas" de um pedido antigo não confere o de hoje (issue #649).
 */
export function trechoDoPedidoAtual<F extends { em: string }>(conversa: F[]): F[] {
  for (let i = conversa.length - 1; i > 0; i--) {
    if (Date.parse(conversa[i].em) - Date.parse(conversa[i - 1].em) > SEPARA_PEDIDOS_MS) return conversa.slice(i);
  }
  return conversa;
}

/**
 * `conversa`: as falas do pedido (cliente e atendente/equipe), mais antigas primeiro. `ctx.conferido`: o cliente
 * respondeu à pergunta que esta conferência mandou fazer e confirmou o que está no pedido.
 */
export function conferirPedidoDoAtendente(
  p: PedidoAConferir,
  conversa: FalaDoPedido[],
  ctx: {
    hoje: string;
    horaAgora?: string | null;
    costumeDaVolta?: string | null;
    /** busca em casa: o bairro de costume do cliente */
    costumeDoBairro?: string | null;
    cidadeConfirmada?: boolean;
    sentidoConfirmado?: boolean;
    conferido?: boolean;
    /** busca em casa: o bairro lido está na tabela de São Luís ou na memória de apelidos (undefined = não conferido) */
    bairroConhecido?: boolean;
    /** os locais de "Outros" cadastrados (BR, aeroporto…) */
    locaisDeOutros?: string[];
    telefoneDoCliente?: string;
  },
): Conferido {
  // a pergunta do atendente vale como a da equipe ("A ida é sábado, certo?" → "Isso")
  const todas = conversa.map((f) => (f.quem === "cliente" ? f : { ...f, quem: "equipe" }));
  conversa = trechoDoPedidoAtual(todas);
  // pedido começado num dia e completado no outro: o que a pausa de 6 h cortou ainda prova, se concordar (48 h)
  const fim = Date.parse(todas.at(-1)?.em ?? "") || 0;
  const recentes = todas.filter((f) => fim - Date.parse(f.em) <= JANELA_HORAS * 3600_000);
  const recentesDoCliente = recentes.filter((f) => f.quem === "cliente" && !ilegivel(f.texto)).map((f) => ({ texto: f.texto, em: f.em }));
  const doCliente = conversa.filter((f) => f.quem === "cliente");
  const ultima = doCliente.at(-1);
  if (ultima && ilegivel(ultima.texto)) {
    return { ok: false, codigo: "MENSAGEM_ILEGIVEL", erro: `Não grave ainda. Mande ao cliente exatamente: "${PERGUNTA_ILEGIVEL}"` };
  }
  const legiveis = doCliente.filter((f) => !ilegivel(f.texto)).map((f) => ({ texto: f.texto, em: f.em }));
  if (p.data === ctx.hoje && viagemDeHojeJaSaiu(p.direcao, ctx.horaAgora)) {
    return { ok: false, codigo: "VIAGEM_JA_SAIU", erro: "A viagem de hoje nesse sentido já saiu. Não grave: pergunte para qual dia ele quer." };
  }
  if (ctx.conferido) return { ok: true };

  const textos = legiveis.map((m) => m.texto);
  // o dia que o atendente disse ("Então pra sábado") e o cliente confirmou ("ok") também prova
  const confirmadas = datasConfirmadas(conversa, false);
  const datas = [...datasEscritas(semFalaDeEncomenda(legiveis)), ...confirmadas].filter((d) => d >= ctx.hoje);
  if (!datas.length) {
    const antes = [...datasEscritas(semFalaDeEncomenda(recentesDoCliente)), ...datasConfirmadas(recentes, false)].filter((d) => d >= ctx.hoje);
    if (antes.length && !antes.includes(p.data)) {
      return { ok: false, codigo: "NAO_BATE_COM_O_CLIENTE", erro: `O dia combinado na conversa foi ${antes.join(" ou ")} e o pedido está em ${p.data}. Pergunte o dia antes de gravar.` };
    }
    datas.push(...antes);
  }
  if (!datas.length) {
    return { ok: false, codigo: "DIA_SEM_PROVA", erro: "O cliente não escreveu o dia da viagem. Pergunte o dia (com o dia da semana) antes de gravar." };
  }
  const origem = origemDoPedido(conversa);
  const cidadeEscrita = cidadeEscritaPeloCliente(textos);
  // uma reserva por endereço (dono, 21/12): 1 passagem das N escritas vale quando o cliente já deu o telefone dos outros N-1
  const pessoas = quantidadeEscrita(textos) ?? 0;
  const separada = p.quantidade === 1 && pessoas > 1 && telefonesDeOutros(conversa, ctx.telefoneDoCliente ?? "").size >= pessoas - 1;
  let naoBate = conferenciaFinal(
    { trip_date: p.data, direction: p.direcao, quantity: p.quantidade, route_point_code: p.ponto, dropoff_location: p.desembarque ?? null },
    legiveis,
    { hoje: ctx.hoje, pedidosLidos: 1, cidadeEscrita, datasConfirmadas: confirmadas, origem },
  );
  if (separada) naoBate = naoBate.filter((n) => !n.includes("passagem(ns)"));
  if (naoBate.length) {
    return {
      ok: false,
      codigo: "NAO_BATE_COM_O_CLIENTE",
      erro: `Não bate com o que o cliente escreveu: ${naoBate.join("; ")}. Pergunte a ele, em uma frase, qual é o certo. Com a resposta, chame de novo com o dado certo (ou com conferido_com_cliente=true se ele confirmar o que está no pedido).${naoBate.some((n) => n.includes("passagem(ns)")) ? " Se são várias pessoas em endereços de embarque diferentes, é uma reserva por endereço, com o telefone de cada pessoa (peça-os ao cliente)." : ""}`,
    };
  }
  // "dia 14 de Pedrinhas… de Pirapemas outra dia 15": o sentido escrito junto do dia tem de ser o do pedido
  const doDia = sentidoDoDiaEscrito(legiveis, p.data);
  if (doDia && doDia !== p.direcao && !ctx.sentidoConfirmado) {
    return {
      ok: false,
      codigo: "NAO_BATE_COM_O_CLIENTE",
      erro: `No dia ${p.data} o cliente escreveu ${doDia === "volta" ? "a Volta" : "a Ida"} e o pedido está na ${p.direcao === "volta" ? "Volta" : "Ida"}. Pergunte qual viagem é em cada dia.`,
    };
  }
  // o cliente escreveu o endereço de onde sai no interior: é Volta (ordem das paradas, AGENTS §8)
  // ...ou o próprio endereço de embarque lido cita Pirapemas/Cantanhede: na dúvida pergunta (nunca decide pela rua)
  if (p.direcao === "ida" && !ctx.sentidoConfirmado && (embarqueNoInteriorEscrito(textos) || cidadeEscritaPeloCliente([p.endereco]))) {
    return {
      ok: false,
      codigo: "SENTIDO_NAO_COMBINA",
      erro: "O cliente escreveu que sai de Pirapemas/Cantanhede (embarque no interior = Volta) e o pedido está na Ida. Pergunte de onde ele sai e para onde vai; chame de novo com o sentido certo (ou sentido_confirmado=true se ele confirmar a Ida).",
    };
  }
  // "Outros" num lugar da cidade (shopping, praça): é busca em casa, pelo bairro (issue #419)
  if (ctx.locaisDeOutros && outroPodeSerBusca({ direction: p.direcao, route_point_code: p.ponto, pickup_detail: p.endereco ?? null }, ctx.locaisDeOutros)) {
    return {
      ok: false,
      codigo: "PONTO_A_CONFERIR",
      erro: `"${p.endereco}" parece um lugar dentro de São Luís, não um local de Outros (BR, posto, aeroporto). Pergunte o bairro para buscar em casa ou confirme o local (se o cliente confirmou, chame de novo com conferido_com_cliente=true).`,
    };
  }
  const ponto = p.direcao === "ida" ? pontoEscrito(textos, PONTOS_ESCRITOS) : null;
  if (ponto && ponto !== p.ponto) {
    return {
      ok: false,
      codigo: "PONTO_A_CONFERIR",
      erro: `O cliente escreveu o embarque "${ponto}" e o pedido está em "${p.ponto}". Pergunte onde ele embarca e chame de novo com o ponto certo (ou com conferido_com_cliente=true se ele confirmar o do pedido).`,
    };
  }
  const bairroErrado = conferirBairro(p, conversa, ctx);
  if (bairroErrado) return bairroErrado;
  // cada número que o cliente escreveu com "passagem/pessoa/vaga" (mensagem a mensagem: a correção conta)
  const escritas = new Set(textos.map((t) => quantidadeEscrita([t])).filter((q): q is number => q != null));
  const comCrianca = passagensComCrianca(textos);
  if (comCrianca) escritas.add(comCrianca.total);
  // um número só (ou a correção dele) já foi conferido pela conferenciaFinal; aqui, o que ela não decide
  const decidida = quantidadeEscrita(textos) != null || comCrianca != null;
  if (!decidida && (escritas.size ? !escritas.has(p.quantidade) : p.quantidade > 1)) {
    return {
      ok: false,
      codigo: "QUANTIDADE_SEM_PROVA",
      erro: `O pedido tem ${p.quantidade} passagem(ns) e ${escritas.size ? `o cliente escreveu ${[...escritas].join(" ou ")}` : "o cliente não escreveu quantas são"}. Pergunte quantas antes de gravar (ou chame de novo com conferido_com_cliente=true se ele confirmar ${p.quantidade}).`,
    };
  }
  if (p.direcao === "volta" && ehCidadeDaVolta(p.ponto) && !ctx.cidadeConfirmada) {
    const dita = (origem?.sentido === "volta" ? pontoDaVoltaPelaOrigem(origem.de) : cidadeEscrita) ??
      cidadeNaRespostaDoEndereco(conversa) ?? cidadeDoEnderecoEscrito(textos)?.cidade ?? null;
    // o que a pausa de 6 h cortou (48 h) só conta se concordar com o ponto
    // ...e a cidade que o atendente disse e o cliente confirmou logo depois ("Saída de Cantanhede" → "Ok")
    const pista = dita ?? cidadeEscritaPeloCliente(recentesDoCliente.map((f) => f.texto)) ?? cidadeEscritaPeloCliente(falasConfirmadas(recentes));
    if (pista !== p.ponto && ctx.costumeDaVolta !== p.ponto) {
      return {
        ok: false,
        codigo: "CIDADE_DA_VOLTA",
        erro: "O cliente não disse se embarca em Pirapemas ou em Cantanhede, e o costume dele não confirma. Pergunte a cidade; com a resposta, chame de novo com cidade_confirmada=true.",
      };
    }
  }
  return { ok: true };
}

/**
 * Ida em "Outros" num lugar que nomeia um bairro de São Luís ("na frente do terminal, na Cohab") é busca em casa nesse
 * bairro, com o lugar como referência. Ficam em Outros os locais cadastrados, BR, aeroporto, Rodoviária, Retorno, Posto
 * Carone e o interior. `conferido`: o cliente respondeu à pergunta e confirmou Outros.
 */
export function conferirOutroEmBairro(
  p: { direcao: string; ponto: string; endereco?: string | null; bairro?: string | null },
  bairros: { neighborhood: string }[],
  locaisDeOutros: string[],
  conferido = false,
  apelidos: { apelido: string; bairro: string; confirmado?: boolean | null }[] = [],
): (Conferido & { ok: false }) | null {
  if (conferido || p.direcao !== "ida" || p.ponto !== "outro") return null;
  const lugar = [p.endereco, p.bairro].filter(Boolean).join(", ");
  // só apelido confirmado recusa: palpite não confirmado não barra a reserva
  const porApelido = bairroPorApelido(lugar, apelidos.filter((a) => a.confirmado === true));
  const bairro = bairroDaTabela(lugar, bairros)?.neighborhood ?? bairros.find((b) => b.neighborhood === porApelido)?.neighborhood;
  if (!bairro || localDeOutros([lugar], locaisDeOutros) || povoadoDoCaminho(lugar, true)) return null;
  const n = ` ${normalizarTexto(lugar)} `;
  if (/ (br|rodovia|beira da estrada|aeroporto|rodoviaria|retorno|carone) /.test(n) || CIDADES_DA_ROTA_FORA.some((c) => n.includes(` ${c} `))) return null;
  return {
    ok: false,
    codigo: "PONTO_A_CONFERIR",
    erro: `"${lugar}" fica no bairro ${bairro}: é busca em casa, não Outros. Chame de novo com o ponto "busca", o bairro "${bairro}" e o lugar como referência no endereço de embarque. Se houver dúvida, pergunte ao cliente; se ele confirmar que é Outros mesmo, chame com conferido_com_cliente=true.`,
  };
}

/** Bairro da busca: conhecido em São Luís e escrito na conversa (ou de costume). Vale para reservar e para alterar. */
export function conferirBairro(
  p: { ponto: string; bairro?: string | null },
  conversa: { texto: string }[],
  ctx: { bairroConhecido?: boolean; costumeDoBairro?: string | null },
): (Conferido & { ok: false }) | null {
  // bairro que São Luís não conhece ("Rodagem", "Piçarreira" são do interior): pergunta antes de buscar na Ida
  if (p.ponto === "busca" && p.bairro && ctx.bairroConhecido === false) {
    return {
      ok: false,
      codigo: "BAIRRO_DESCONHECIDO",
      erro: `"${p.bairro}" não é um bairro de São Luís que conhecemos. Confirme com o cliente o bairro onde buscar (e se ele sai mesmo de São Luís, na Ida). Se ele já confirmou esse nome mais de uma vez (ou não sabe outro), chame de novo com conferido_com_cliente=true: a reserva sai com o valor a confirmar pela equipe (avise a equipe com avisar_equipe para confirmar o bairro e o valor), sem pedir mais nada.`,
    };
  }
  // bairro da busca em casa sem prova na conversa nem no costume: pergunta (issue #419)
  if (p.bairro && !bairroTemProva(p.bairro, { textos: conversa.map((f) => f.texto), costume: ctx.costumeDoBairro })) {
    return {
      ok: false,
      codigo: "BAIRRO_SEM_PROVA",
      erro: `Ninguém escreveu o bairro "${p.bairro}" na conversa. Pergunte ao cliente o bairro onde buscar e chame de novo com o que ele disser.`,
    };
  }
  return null;
}

// ponto de embarque que o cliente escreveu na Ida ("outro" fica de fora: "BR" aparece em endereço de busca)
const PONTOS_ESCRITOS = ["rodoviaria", "retorno", "postocarone", "busca"];

/** Pergunta que o código mandou fazer -> flag que o modelo pode marcar depois que o cliente responder (issue #674). */
export const PERGUNTA_QUE_LIBERA: Record<string, string[]> = {
  cidade_confirmada: ["CIDADE_A_CONFIRMAR", "CIDADE_DA_VOLTA"],
  sentido_confirmado: ["SENTIDO_NAO_COMBINA", "SENTIDO_A_CONFIRMAR", "NAO_BATE_COM_O_CLIENTE"],
  conferido_com_cliente: ["NAO_BATE_COM_O_CLIENTE", "QUANTIDADE_SEM_PROVA", "BAIRRO_DESCONHECIDO", "PONTO_A_CONFERIR", "UMA_RESERVA_POR_ENDERECO"],
  em_pe: ["SO_EM_PE"],
};

/**
 * O modelo não se dá o sim sozinho: a flag só vale se o código fez aquela pergunta num turno ANTERIOR (o pedido
 * guarda os códigos) e há mensagem nova do cliente desde então. Senão é como se não tivesse vindo: pergunta de novo.
 */
export function soFlagsPerguntadas<T extends Record<string, unknown>>(
  args: T,
  salvo: { perguntas?: string[]; ultima_mensagem_id?: number | null } | null,
  mensagemId: number,
): T {
  const feitas = mensagemId > (salvo?.ultima_mensagem_id ?? 0) ? salvo?.perguntas ?? [] : [];
  const limpo = { ...args };
  for (const [flag, codigos] of Object.entries(PERGUNTA_QUE_LIBERA)) {
    if (flag in limpo && !codigos.some((c) => feitas.includes(`#${c}`))) delete limpo[flag];
  }
  return limpo;
}

const MOTIVOS: Record<string, string> = {
  campo_obrigatorio_ausente: "este campo vai gravado e falta a citação dele em provas",
  campo_sem_prova: "a frase está vazia",
  prova_fora_da_fala_do_cliente: "a frase não está, como escrita, numa mensagem do CLIENTE (copie exatamente)",
  prova_em_contexto: "a frase é de um trecho que você mesmo marcou como contexto",
  responde_a_nao_e_pergunta_da_empresa: "a pergunta citada não foi feita por nós, copie-a exatamente da mensagem da empresa que o cliente respondeu",
  data_diferente_da_prova: "a data gravada não é a da frase e da pergunta citadas",
  mesma_prova_nos_dois_lugares: "a mesma frase não cita os dois lugares; cite uma frase para cada",
  embarque_igual_ao_desembarque: "embarque e desembarque iguais",
};

/** O que a IA cita para um campo: a frase literal do cliente e, se ela responde a uma pergunta nossa, a pergunta. */
type ProvaCitada = { frase?: string | null; pergunta?: string | null };

/**
 * Prova por campo (issue #630), POR CIMA das conferências de sempre: o que elas recusaram continua recusado, e o que
 * passaram só grava se cada campo vier com a frase do cliente. `campos`: o valor gravado de cada campo (vazio = não exige).
 */
export function conferirComProva(
  atual: Conferido,
  campos: Record<string, string | number | null | undefined>,
  provas: unknown,
  contexto: unknown,
  conversa: FalaDoPedido[],
): Conferido {
  const obrigatorios = Object.keys(campos).filter((k) => campos[k] != null && campos[k] !== "");
  if (!atual.ok || !obrigatorios.length) return atual;
  const falas = conversa.map((f, id) => ({ id, quem: f.quem === "cliente" ? "cliente" as const : "equipe" as const, texto: f.texto, em: f.em }));
  const citadas = (provas && typeof provas === "object" ? provas : {}) as Record<string, ProvaCitada | undefined>;
  const item = Object.fromEntries(obrigatorios.flatMap((k) => {
    const c = citadas[k];
    if (!c) return [];
    const p = normalizarTexto(String(c.pergunta ?? ""));
    // pergunta citada que ninguém da empresa fez: id -1, reprovada
    const responde_a = p ? (falas.findLast((f) => f.quem !== "cliente" && normalizarTexto(f.texto).includes(p))?.id ?? -1) : null;
    return [[k, { valor: campos[k]!, prova: String(c.frase ?? ""), responde_a }]];
  }));
  const erros = Array.isArray(contexto)
    ? conferirProvas({ campos: item }, contexto.map((c) => ({ ...c, trecho: String(c?.trecho ?? "") })) as TrechoDeContexto[], falas, obrigatorios)
    : [{ campo: "contexto", motivo: "contexto_ausente" }];
  if (!erros.length) return atual;
  return {
    ok: false,
    codigo: "PROVA_SEM_FRASE",
    erro: !Array.isArray(contexto)
      ? "Não grave ainda: faltou o parâmetro contexto. Chame de novo com os mesmos dados e inclua contexto, no formato pedido na descrição do parâmetro."
      : `Não grave ainda: falta prova (${erros.map((e) => `${e.campo}: ${MOTIVOS[e.motivo] ?? e.motivo}`).join("; ")}). Cite em provas a frase do cliente, copiada como ele escreveu (e em pergunta, a sua pergunta que ela respondeu). Se ele não disse, pergunte a ele.`,
  };
}

/**
 * Dias que o cliente escreveu (ou confirmou) no pedido e que ainda não têm reserva: "ida dia 24 e volta dia 27"
 * com só a Ida gravada. O atendente pergunta, em vez de deixar o outro dia sumir calado.
 */
export function diasAindaSemReserva(conversa: FalaDoPedido[], datasReservadas: string[], hoje: string): string[] {
  const trecho = trechoDoPedidoAtual(conversa.map((f) => (f.quem === "cliente" ? f : { ...f, quem: "equipe" })));
  const doCliente = trecho.filter((f) => f.quem === "cliente" && !ilegivel(f.texto)).map((f) => ({ texto: f.texto, em: f.em }));
  const escritas = [...datasEscritas(semFalaDeEncomenda(doCliente)), ...datasConfirmadas(trecho)];
  const soPerguntados = new Set(diasSoPerguntados(doCliente, datasReservadas));
  return datasSemPedido(escritas, datasReservadas, [], hoje).filter((d) => !soPerguntados.has(d));
}

/**
 * Passageiros em endereços de embarque DIFERENTES não cabem numa reserva só (dono, 21/12): é uma reserva por endereço, cada
 * uma no telefone da pessoa que viaja dali. Com 2+ passagens a IA lista o endereço de CADA passageiro (um item por pessoa,
 * repetido se sobem juntos): uma lista de 1 item deixava passar pessoas de endereços diferentes numa reserva só.
 */
export function conferirUmaReservaPorEndereco(
  quantidade: number,
  enderecos: unknown,
  detalhe: string | null | undefined,
  conversa: { quem: string; texto: string }[],
  telefoneDoCliente = "",
  conferido = false,
): Conferido {
  const lista = (Array.isArray(enderecos) ? enderecos : []).map((e) => String(e ?? "").trim()).filter(Boolean);
  if (quantidade < 2 || (!detalhe?.trim() && !lista.length)) return { ok: true };
  if (lista.length !== quantidade) {
    return {
      ok: false,
      codigo: "FALTAM_OS_ENDERECOS",
      erro: `Antes de gravar, preencha enderecos_dos_passageiros com UM endereço de embarque por passageiro (${quantidade} itens, o que o cliente escreveu para cada um; repita o texto quando sobem no mesmo lugar) e chame de novo. Se não souber de onde cada um sai, pergunte.`,
    };
  }
  if (new Set(lista.map((e) => normalizarTexto(e))).size === 1) {
    // o mesmo endereço para todos, mas com telefones de outras pessoas: o que veio junto de cada um costuma ser o embarque dela
    if (conferido || telefonesDeOutros(conversa, telefoneDoCliente).size < 2) return { ok: true };
    return {
      ok: false,
      codigo: "UMA_RESERVA_POR_ENDERECO",
      erro: "Os telefones que o cliente escreveu indicam outros passageiros. Releia o que veio junto de cada telefone (provavelmente o endereço de EMBARQUE de cada um) e faça uma reserva por endereço, com o telefone de cada um. Só se o cliente confirmar que todos sobem no mesmo lugar, chame de novo com conferido_com_cliente=true.",
    };
  }
  const doCliente = normalizarTexto(conversa.filter((f) => f.quem === "cliente").map((f) => f.texto).join("\n"));
  const fora = lista.filter((e) => !doCliente.includes(normalizarTexto(e)));
  if (fora.length) return { ok: false, codigo: "ENDERECO_FORA_DA_CONVERSA", erro: `O cliente não escreveu, assim, o endereço: ${fora.join("; ")}. Copie cada endereço como ele escreveu, ou pergunte.` };
  return {
    ok: false,
    codigo: "UMA_RESERVA_POR_ENDERECO",
    erro: "Passageiros em endereços diferentes são uma reserva por endereço, cada uma com o telefone da pessoa que viaja dali. Pergunte ao cliente o telefone de cada pessoa (e o nome, se ele disser); nunca invente nem use o telefone do próprio cliente para outra pessoa. Depois chame criar_reserva uma vez por endereço: quantidade 1, endereco_embarque daquele endereço e telefone_passageiro/nome_passageiro dessa pessoa (a que fala com você, se for uma delas, sem telefone_passageiro).",
  };
}

// DDD e 55 opcionais; não atravessa linha nem pega pedaço de número maior (preço, casa). O ponto de "Tel." não é número maior
const TELEFONE_ESCRITO = /(?<!\d|\d[.,])(?:(?:\+?55[ -]?)?\(?\d{2}\)?[ -]?)?(?:9[ .-]?)?\d{4}[ -]?\d{4}(?!\d|[.,]\d)/g;

/** Telefones distintos (8 últimos dígitos) que o cliente escreveu e não são o dele. */
function telefonesDeOutros(conversa: { quem: string; texto: string }[], doCliente: string): Set<string> {
  const achados = conversa.filter((f) => f.quem === "cliente").flatMap((f) => f.texto.match(TELEFONE_ESCRITO) ?? []);
  const outros = new Set(achados.map((t) => t.replace(/\D/g, "").slice(-8)));
  outros.delete(doCliente.replace(/\D/g, "").slice(-8));
  return outros;
}

/** O telefone do passageiro foi escrito pelo cliente (ou veio no contato compartilhado): compara os 9 últimos dígitos. */
export function telefoneNaConversa(telefone: string, conversa: { quem: string; texto: string }[]): boolean {
  const fim = telefone.replace(/\D/g, "").slice(-9);
  return fim.length === 9 && conversa.some((f) => f.quem === "cliente" && f.texto.replace(/\D/g, "").includes(fim));
}

/** O cliente escreveu o mesmo bairro em duas mensagens ou mais: já confirmou o nome, não há mais o que perguntar (valor fica a confirmar). */
export function bairroRepetidoPeloCliente(bairro: string | null | undefined, conversa: { quem: string; texto: string }[]): boolean {
  const b = normalizarTexto(bairro ?? "");
  return !!b && conversa.filter((f) => f.quem === "cliente" && normalizarTexto(f.texto).includes(b)).length >= 2;
}

/**
 * Alterar reserva: o que MUDOU (dia, quantidade) passa pela mesma conferência de quem reserva (issue #649; o que não
 * mudou não precisa estar na conversa de hoje). `quantidade.atual`: a de antes, porque "mais uma" escreve o acréscimo.
 */
export function conferirMudancaDoAtendente(
  m: { data?: string | null; quantidade?: { nova: number; atual: number } | null },
  conversa: FalaDoPedido[],
  ctx: { hoje: string; conferido?: boolean },
): Conferido {
  if (ctx.conferido) return { ok: true };
  const trecho = trechoDoPedidoAtual(conversa.map((f) => (f.quem === "cliente" ? f : { ...f, quem: "equipe" })));
  const legiveis = trecho.filter((f) => f.quem === "cliente" && !ilegivel(f.texto)).map((f) => ({ texto: f.texto, em: f.em }));
  if (m.data) {
    const datas = [...datasEscritas(semFalaDeEncomenda(legiveis)), ...datasConfirmadas(trecho, false)].filter((d) => d >= ctx.hoje);
    if (!datas.length) return { ok: false, codigo: "DIA_SEM_PROVA", erro: "O cliente não escreveu o novo dia. Pergunte para qual dia ele quer mudar antes de alterar." };
    if (!datas.includes(m.data)) {
      return { ok: false, codigo: "NAO_BATE_COM_O_CLIENTE", erro: `O dia que o cliente escreveu foi ${datas.join(" ou ")} e a alteração está em ${m.data}. Pergunte o dia antes de alterar.` };
    }
  }
  if (m.quantidade) {
    const textos = legiveis.map((f) => f.texto);
    const escritas = new Set(textos.map((t) => quantidadeEscrita([t])).filter((q): q is number => q != null));
    const comCrianca = passagensComCrianca(textos);
    if (comCrianca) escritas.add(comCrianca.total);
    const { nova, atual } = m.quantidade;
    if (![nova, Math.abs(nova - atual)].some((q) => escritas.has(q))) {
      return {
        ok: false,
        codigo: "QUANTIDADE_SEM_PROVA",
        erro: `A alteração deixa a reserva com ${nova} passagem(ns) e ${escritas.size ? `o cliente escreveu ${[...escritas].join(" ou ")}` : "o cliente não escreveu quantas"}. Pergunte quantas passagens ele quer ficar (ou chame de novo com conferido_com_cliente=true se ele confirmar ${nova}).`,
      };
    }
  }
  return { ok: true };
}

/**
 * Cancelar ou alterar: se o cliente citou o dia ou o sentido ("a de sexta", "a ida") e a reserva que o modelo escolheu
 * não é nenhuma das citadas, pergunta qual (reaproveita o `reservasCitadas` do revisor). Sem citação, não decide aqui.
 */
export function conferirReservaCitada(
  escolhida: string,
  reservas: { id: string; data: string; direcao: "ida" | "volta" }[],
  conversa: FalaDoPedido[],
): Conferido {
  const citadas = trechoDoPedidoAtual(conversa)
    .filter((f) => f.quem === "cliente" && !ilegivel(f.texto))
    .map((f) => reservasCitadas(f.texto, reservas, f.em))
    .filter((c) => c.length > 0 && c.length < reservas.length);
  if (!citadas.length || citadas.some((c) => c.some((r) => r.id === escolhida))) return { ok: true };
  return {
    ok: false,
    codigo: "RESERVA_NAO_BATE",
    erro: "A reserva escolhida não é a que o cliente citou (dia ou sentido). Pergunte qual reserva ele quer, mostrando as dele, e chame de novo com a certa.",
  };
}
