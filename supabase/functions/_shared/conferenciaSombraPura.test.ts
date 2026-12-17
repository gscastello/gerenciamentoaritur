import { assertEquals } from "jsr:@std/assert@1";
import { conferenciasEmSombra, montarLados, montarRetrato, type PedidoLidoEmSombra } from "./conferenciaSombraPura.ts";
import { paraEquivalencias } from "./equivalenciasDeLugar.ts";
import { conferirLugar } from "./lugarConhecidoPura.ts";

const ctx = {
  bairros: [{ neighborhood: "Cohab Anil" }, { neighborhood: "Tirirical" }],
  locaisDeOutros: ["Estiva"],
  lugarNaBase: (t: string) => /rua do sol/i.test(t),
};
const eq = paraEquivalencias(null);
const base = { telefone: "5598981110000", ctx, equivalencias: eq, retratoDoDia: () => [] };
const ped = (p: Partial<PedidoLidoEmSombra>): PedidoLidoEmSombra => ({ tipo: "passagem", data: "2026-12-10", direcao: "ida", desembarque: "Pirapemas", ...p });

Deno.test("#638: Tirirical sozinho pergunta; 'retorno do Tirirical' é o Retorno", () => {
  assertEquals(conferirLugar({ textoDoEmbarque: "Tirirical", ponto: null, buscaEmCasa: true }, eq).ok, false);
  const s = conferirLugar({ textoDoEmbarque: "Tirirical", ponto: null, buscaEmCasa: true }, eq);
  assertEquals(s.ok === false && s.motivo, "perguntar_ponto_ou_busca");
  assertEquals(conferirLugar({ textoDoEmbarque: "São Cristóvão", ponto: "retorno", buscaEmCasa: false }, eq).ok, false);
  const r = conferirLugar({ textoDoEmbarque: "retorno do Tirirical", ponto: null, buscaEmCasa: true }, eq);
  assertEquals(r.ok === false && r.motivo, "busca_em_casa_de_lugar_conhecido");
  assertEquals(r.ok === false && r.pontoSugerido, "retorno");
  assertEquals(conferirLugar({ textoDoEmbarque: "retorno do Tirirical", ponto: "retorno", buscaEmCasa: false }, eq), { ok: true });
  assertEquals(conferirLugar({ textoDoEmbarque: "terminal das vans", ponto: "retorno", buscaEmCasa: false }, eq), { ok: true });
});

Deno.test("#638: tabela vazia ou inativa cai no mapa embutido", () => {
  assertEquals(paraEquivalencias([]).length, paraEquivalencias(null).length);
  assertEquals(paraEquivalencias([{ termo: "x", ponto: "retorno", ambiguo: false, ativo: false }]).length, 0);
});

Deno.test("#638: lados do sentido vêm de bairro, BR, ponto e base de lugares", () => {
  assertEquals(montarLados(ped({ bairro: "Cohab Anil" }), ctx).embarque, "sao_luis");
  assertEquals(montarLados(ped({ endereco: "Estiva" }), ctx).embarque, "sao_luis");
  assertEquals(montarLados(ped({ direcao: "volta", ponto: "cantanhede", desembarque: "Cohab Anil" }), ctx).embarqueParada, "cantanhede");
  const amb = montarLados(ped({ direcao: "volta", endereco: "Rua do Sol 10" }), ctx);
  assertEquals([amb.embarque, amb.cidadeDita], ["ambiguo", false]);
});

Deno.test("#638: Volta com embarque em São Luís reprova; rua repetida sem cidade pergunta", () => {
  const r = conferenciasEmSombra({ ...base, pedidos: [ped({ direcao: "volta", bairro: "Cohab Anil", desembarque: "Pirapemas" })] });
  assertEquals(r.filter((x) => x.conferencia === "sentido").map((x) => x.sugestao), ["ida"]);
  const p = conferenciasEmSombra({ ...base, pedidos: [ped({ direcao: "ida", endereco: "Rua do Sol 10", desembarque: "" })] });
  assertEquals(p.filter((x) => x.conferencia === "sentido").map((x) => x.sugestao), ["perguntar"]);
});

Deno.test("#638: reserva irmã usa o retrato do dia (nono dígito) e ficha ligada", () => {
  const retrato = montarRetrato([
    { status: "confirmada", customers: { name: "Ana Exemplo", phone: "559881110000", phone_secondary: null }, trips: { trip_date: "2026-12-10", direction: "ida" } },
    { status: "confirmada", customers: { name: "Bia", phone: "5598982220000", phone_secondary: "5598981110000" }, trips: { trip_date: "2026-12-11", direction: "volta" } },
    { status: "confirmada", customers: null, trips: null },
  ]);
  assertEquals(retrato.length, 2);
  const r = conferenciasEmSombra({ ...base, pedidos: [ped({ bairro: "Cohab Anil" })], retratoDoDia: (d) => retrato.filter((x) => x.data === d) });
  assertEquals(r.filter((x) => x.conferencia === "reserva_irma").map((x) => x.motivo), ["ja_existe"]);
  const irma = conferenciasEmSombra({ ...base, pedidos: [ped({ data: "2026-12-11", direcao: "volta", endereco: "Pirapemas centro", desembarque: "Cohab Anil" })], retratoDoDia: (d) => retrato.filter((x) => x.data === d) });
  assertEquals(irma.filter((x) => x.conferencia === "reserva_irma").map((x) => x.motivo), ["talvez_irma"]); // o número do pedido está ligado à ficha de outra reserva
});

Deno.test("#638: a conferência nunca altera os pedidos e nunca lança", () => {
  const pedidos = [ped({ direcao: "volta", bairro: "Cohab Anil" }), ped({ tipo: "encomenda" }), ped({ direcao: null, data: null })];
  const antes = JSON.stringify(pedidos);
  conferenciasEmSombra({ ...base, pedidos });
  assertEquals(JSON.stringify(pedidos), antes);
  // dependência que explode: a lista só perde aquela conferência
  const r = conferenciasEmSombra({
    ...base,
    pedidos: [ped({ bairro: "Cohab Anil" })],
    retratoDoDia: () => {
      throw new Error("falha no banco");
    },
  });
  assertEquals(r, []);
  // entrada torta não derruba
  assertEquals(conferenciasEmSombra({ ...base, pedidos: undefined as never }), []);
});

Deno.test("#761 bairro de São Luís que também é rua do interior não prova o lado", () => {
  const ctx = { bairros: [{ neighborhood: "Vila Palmeira" }], locaisDeOutros: [], lugarNaBase: () => true };
  assertEquals(montarLados({ endereco: "Vila Palmeira" }, ctx).embarque, "ambiguo");
});

Deno.test("#761 Buscar em Casa, Posto Carone e BR são São Luís; cidade escrita no endereço vence", () => {
  const ctx = { bairros: [], locaisDeOutros: [], lugarNaBase: () => true };
  assertEquals(montarLados({ ponto: "busca", endereco: "Rua Nova" }, ctx).embarque, "sao_luis");
  assertEquals(montarLados({ ponto: "outro", endereco: "Posto Carone" }, ctx).embarque, "sao_luis");
  assertEquals(montarLados({ ponto: "outro", endereco: "BR, em frente à loja" }, ctx).embarque, "sao_luis");
  assertEquals(montarLados({ ponto: "outro", endereco: "Turu" }, { ...ctx, bairros: [{ neighborhood: "Turu" }], lugarNaBase: () => false }).embarque, "sao_luis");
  assertEquals(montarLados({ ponto: "busca", endereco: "Rua A, Pirapemas" }, ctx).embarque !== "sao_luis", true);
});
