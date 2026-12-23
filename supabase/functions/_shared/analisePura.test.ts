import { assertEquals, assertFalse } from "jsr:@std/assert";
import { comTextoDasMedidas, textoDaMedida } from "./analisePura.ts";

Deno.test("medida sem amostra ou nula nunca vira 0", () => {
  assertEquals(textoDaMedida({ valor: null, amostra: 0 }), "sem dados");
  assertEquals(textoDaMedida({ valor: 0, amostra: 0 }), "sem dados");
  assertEquals(textoDaMedida(null), "sem dados");
  assertEquals(textoDaMedida({ valor: null, amostra: 0, motivo: "não existe fonte" }), "não medido (não existe fonte)");
  assertEquals(textoDaMedida({ valor: 12, amostra: 40 }, "ms"), "12 ms (amostra 40)");
});

Deno.test("comTextoDasMedidas troca as medidas em qualquer nível e preserva o resto", () => {
  const r = comTextoDasMedidas({ tema: "x", contagens: { a: { valor: null, amostra: 0 }, b: { valor: 3, amostra: 9 } }, itens: [{ n: 1 }] }) as Record<string, unknown>;
  assertEquals(r.contagens, { a: "sem dados", b: "3 (amostra 9)" });
  assertEquals(r.itens, [{ n: 1 }]);
  assertFalse(JSON.stringify(r).includes('"valor"'));
});

import { assert } from "jsr:@std/assert";
import { FERRAMENTAS_DO_ASSISTENTE } from "./assistentePuro.ts";
import { autorizar } from "./autorizacaoPura.ts";
import { rotear } from "./roteador.ts";

Deno.test("analisar e metricas: consulta do motor Arion, só admin, e o modelo as recebe só como admin", () => {
  for (const n of ["analisar", "metricas"]) {
    const r = rotear(n);
    assert(r.ok && r.rota.motor === "arion" && r.rota.natureza === "consulta", n);
    assert(FERRAMENTAS_DO_ASSISTENTE.some((f) => f.name === n), n);
    assert(autorizar("admin", n, { servidor: false }).ok);
    for (const papel of ["atendente", "financeiro", "motorista", ""]) assertFalse(autorizar(papel, n, { servidor: true }).ok, `${n} ${papel}`);
  }
});
