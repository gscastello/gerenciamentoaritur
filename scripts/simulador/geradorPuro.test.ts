import { assert, assertEquals } from "jsr:@std/assert@1";
import { amostraEstratificada, conferirGerada, estratoDoCaso, fatosPreservados } from "./geradorPuro.ts";

const LUG = ["Pirapemas", "São Luís", "Cantanhede", "Rua Grande"];
const O = ["Oi, tem vaga dia 12 de Pirapemas pra São Luís?", "2 passagens às 5h"];

Deno.test("fatos: paráfrase que mantém tudo passa; perder fato ou inventar fato é descartado", () => {
  assertEquals(fatosPreservados(O, ["oi tem lugar dia 12 saindo de pirapemas indo pra sao luis", "queria 2 as 5h"], "parafrase", LUG), { ok: true });
  assertEquals(fatosPreservados(O, ["oi tem lugar dia 12 de pirapemas pra sao luis", "queria passagens"], "parafrase", LUG), { ok: false, motivo: "fato_perdido:numero" });
  assertEquals(fatosPreservados(O, ["tem lugar dia 12 de pirapemas", "2 passagens as 5h"], "parafrase", LUG), { ok: false, motivo: "fato_perdido:lugar" });
  assertEquals(fatosPreservados(O, ["oi tem vaga dia 13 de pirapemas pra sao luis", "2 passagens as 5h"], "parafrase", LUG), { ok: false, motivo: "numero_novo" });
  assertEquals(fatosPreservados(O, ["oi tem vaga dia 12 de pirapemas pra cantanhede", "2 as 5h"], "parafrase", LUG), { ok: false, motivo: "lugar_novo" });
  assertEquals(fatosPreservados(O, ["oi", "2 as 5h"].slice(0, 1), "parafrase", LUG), { ok: false, motivo: "numero_de_mensagens" });
});

Deno.test("fatos: áudio pode errar o som do fato, mas não inventar um novo", () => {
  assertEquals(fatosPreservados(O, ["oi tem vaga dia 12 de pira pemas pra sao lu is", "2 passa gens as 5h"], "audio", LUG), { ok: true });
  assertEquals(fatosPreservados(O, ["oi tem vaga dia 12 de pirapemas pra sao luis", "3 passagens as 5h"], "audio", LUG), { ok: false, motivo: "numero_novo" });
});

Deno.test("amostra: tamanho exato, proporcional, mesma semente = mesmo conjunto", () => {
  const casos = [...Array(100)].map((_, i) => ({ id: `c${String(i).padStart(3, "0")}`, estrato: i < 70 ? "a" : i < 90 ? "b" : "c" }));
  const s = amostraEstratificada(casos, 20);
  assertEquals(s.length, 20);
  assertEquals(s, amostraEstratificada(casos, 20));
  const de = (e: string) => s.filter((id) => casos.find((c) => c.id === id)!.estrato === e).length;
  assert(de("a") > de("b") && de("b") >= de("c") && de("c") >= 1);
  assert(amostraEstratificada(casos, 20, 7).join() !== s.join());
  assertEquals(amostraEstratificada(casos, 500).length, 100);
});

Deno.test("estrato: sentido, dia relativo e bairro", () => {
  assertEquals(estratoDoCaso([{ direction: "volta", trip_date: "2026-03-13", pickup_neighborhood: null }], "2026-03-12T12:00:00Z"), "volta|amanha|sem_bairro");
  assertEquals(estratoDoCaso([{ direction: "ida", trip_date: "2026-03-12", pickup_neighborhood: "Centro" }], "2026-03-12T12:00:00Z"), "ida|hoje|bairro");
});

Deno.test("linha do gerador: confere caso, tipo, n e fatos", () => {
  const itens = new Map([["c1", { mensagens: O }]]);
  assertEquals(conferirGerada({ caso: "x", tipo: "audio", n: 1, mensagens: [] }, itens, LUG), { ok: false, motivo: "caso_fora_do_lote" });
  assertEquals(conferirGerada({ caso: "c1", tipo: "poema", n: 1, mensagens: O }, itens, LUG), { ok: false, motivo: "tipo_invalido" });
  assertEquals(conferirGerada({ caso: "c1", tipo: "audio", n: 3, mensagens: O }, itens, LUG), { ok: false, motivo: "n_invalido" });
  assertEquals(conferirGerada({ caso: "c1", tipo: "audio", n: 1, mensagens: ["dia 12 pirapemas", "2 5h"] }, itens, LUG).ok, true);
});
