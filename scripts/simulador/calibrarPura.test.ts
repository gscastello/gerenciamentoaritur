import { assertEquals } from "jsr:@std/assert@1";
import { calibrar, producaoMaisRecente } from "./calibrarPura.ts";

const criar = (d: string, q = 1) => ({ tipo: "criar", trip_date: d, direction: "volta", quantity: q });
Deno.test("produção: só atendente-*, a mais recente por caso, sem erro", () => {
  const p = producaoMaisRecente([
    { caso_id: "aaaaaaaa-1", rodada: "atendente-1", resultado: "errado", criado_em: "2026-12-01T00:00:00Z" },
    { caso_id: "aaaaaaaa-1", rodada: "atendente-2", resultado: "certo", criado_em: "2026-12-02T00:00:00Z", lido: { acoes: [criar("2026-12-05")] } },
    { caso_id: "bbbbbbbb-1", rodada: "c638", resultado: "certo" },
    { caso_id: "cccccccc-1", rodada: "atendente-1", resultado: "erro" },
  ]);
  assertEquals(p, [{ caso: "aaaaaaaa", resultado: "certo", primeira: "2026-12-05|volta|1" }]);
});
Deno.test("calibração: concordância, κ, primeira ação e casos sem simulação", () => {
  const prod = [
    { caso: "a", resultado: "certo", primeira: "2026-12-05|volta|1" },
    { caso: "b", resultado: "pendente", primeira: null },
    { caso: "c", resultado: "errado", primeira: "2026-12-06|volta|1" },
    { caso: "d", resultado: "certo", primeira: null },
  ];
  const sim = [
    { caso: "a", resultado: "certo", acoes: [criar("2026-12-05")] },
    { caso: "b", resultado: "pendente" },
    { caso: "c", resultado: "certo", acoes: [criar("2026-12-07")] },
  ];
  const r = calibrar(prod, sim);
  assertEquals([r.n, r.concordancia, r.primeiraAcao, r.faltando], [3, 2 / 3, { n: 2, concordancia: 0.5 }, ["d"]]);
});
