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
  origemEscrita,
  type FalaDoPedido,
  origemDoPedido,
  passagensComCrianca,
  pontoDaVoltaPelaOrigem,
  quantidadeEscrita,
  semFalaDeEncomenda,
  sentidoDoDiaEscrito,
} from "./pedidoDoCliente.ts";
import { normalizarTexto } from "./grafia.ts";
import { bairroTemProva, CIDADES_DA_VOLTA, JANELA_HORAS, outroPodeSerBusca, cidadeEscritaPeloCliente, ehMensagemIlegivel, SEPARA_PEDIDOS_MS, viagemDeHojeJaSaiu } from "./rascunhoPuro.ts";

/** Texto aprovado pelo dono em 08/12 (spec do atendente, §3). */
export const PERGUNTA_ILEGIVEL = "Não consegui ler sua última mensagem. Se você corrigiu algum dado, pode mandar de novo?";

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
    /** o trecho que a IA citou como prova do dia desta viagem (issue #652) */
    trechoDoDia?: string | null;
    /** o trecho que a IA citou como o lugar de onde o cliente sai (issue #652) */
    trechoDeOndeSai?: string | null;
    /** os locais de "Outros" cadastrados (BR, aeroporto…) */
    locaisDeOutros?: string[];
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
  // a prova citada pela IA tem de estar na conversa, como foi escrita, e dizer o que o pedido diz (issue #652)
  // a IA junta mensagens ("Rua X. Pirapemas"): cada pedaço do trecho tem de estar escrito na conversa
  const citado = (t: string) => {
    const achar = (x: string) => recentes.find((f) => normalizarTexto(f.texto).includes(normalizarTexto(x)));
    const pedacos = t.split(/[.;,\n]+/).map((x) => x.trim()).filter((x) => x.length >= 3);
    return pedacos.length && pedacos.every(achar) ? achar(pedacos[0]) : undefined;
  };
  if (ctx.trechoDoDia?.trim()) {
    const onde = citado(ctx.trechoDoDia);
    const ditas = onde ? datasEscritas([{ texto: ctx.trechoDoDia, em: onde.em }]) : [];
    if (!onde || (ditas.length && !ditas.includes(p.data))) {
      return { ok: false, codigo: "DIA_SEM_PROVA", erro: `O trecho citado como prova do dia ${onde ? `diz ${ditas.join(" ou ")}, não ${p.data}` : "não está na conversa"}. Confira o dia desta viagem com o cliente.` };
    }
  }
  if (ctx.trechoDeOndeSai?.trim()) {
    const onde = citado(ctx.trechoDeOndeSai);
    // "de Cantanhede pra São Luís" (origem e destino) ou "Rua X, Pirapemas" (endereço no interior) dizem o sentido
    const sentido = origemEscrita(ctx.trechoDeOndeSai)?.sentido ?? (embarqueNoInteriorEscrito([ctx.trechoDeOndeSai]) || cidadeDoEnderecoEscrito([ctx.trechoDeOndeSai]) ? "volta" : null);
    if (!onde || (sentido && sentido !== p.direcao && !ctx.sentidoConfirmado)) {
      return {
        ok: false,
        codigo: "SENTIDO_NAO_COMBINA",
        erro: onde ? `De onde ele sai ("${ctx.trechoDeOndeSai}") é ${sentido === "volta" ? "Volta" : "Ida"} e o pedido está na ${p.direcao === "volta" ? "Volta" : "Ida"}. Confira com ele.` : "O trecho de onde ele sai não está na conversa. Pergunte de onde ele sai.",
      };
    }
  }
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
  const naoBate = conferenciaFinal(
    { trip_date: p.data, direction: p.direcao, quantity: p.quantidade, route_point_code: p.ponto, dropoff_location: p.desembarque ?? null },
    legiveis,
    { hoje: ctx.hoje, pedidosLidos: 1, cidadeEscrita, datasConfirmadas: confirmadas, origem },
  );
  if (naoBate.length) {
    return {
      ok: false,
      codigo: "NAO_BATE_COM_O_CLIENTE",
      erro: `Não bate com o que o cliente escreveu: ${naoBate.join("; ")}. Pergunte a ele, em uma frase, qual é o certo. Com a resposta, chame de novo com o dado certo (ou com conferido_com_cliente=true se ele confirmar o que está no pedido).`,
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
      erro: `"${p.endereco}" parece um lugar dentro de São Luís, não um local de Outros (BR, posto, aeroporto). Pergunte o bairro para buscar em casa ou confirme o local.`,
    };
  }
  // bairro que São Luís não conhece ("Rodagem", "Piçarreira" são do interior): pergunta antes de buscar na Ida
  if (p.ponto === "busca" && p.bairro && ctx.bairroConhecido === false) {
    return {
      ok: false,
      codigo: "BAIRRO_DESCONHECIDO",
      erro: `"${p.bairro}" não é um bairro de São Luís que conhecemos. Confirme com o cliente o bairro onde buscar (e se ele sai mesmo de São Luís, na Ida).`,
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
