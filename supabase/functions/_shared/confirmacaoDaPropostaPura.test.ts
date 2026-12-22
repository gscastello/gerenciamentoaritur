import { assertEquals } from "jsr:@std/assert";
import { classificarResposta, decisaoDaResposta } from "./confirmacaoDaPropostaPura.ts";

const casos: [string, ReturnType<typeof classificarResposta>][] = [
  ["Sim.", "confirmar"], ["sim", "confirmar"], ["SIM!", "confirmar"], ["simm", "confirmar"], ["pode sim", "confirmar"],
  ["Pode gravar", "confirmar"], ["isso", "confirmar"], ["Isso mesmo!", "confirmar"], ["confirma", "confirmar"], ["Confirmo.", "confirmar"],
  ["ok", "confirmar"], ["sim, por favor", "confirmar"], ["Sim sim", "confirmar"], ["pode confirmar", "confirmar"],
  ["não", "recusar"], ["Não.", "recusar"], ["nao", "recusar"], ["cancela", "recusar"], ["deixa pra lá", "recusar"],
  ["Não, deixe para depois", "recusar"], ["esquece", "recusar"],
  ["Sim, mas na sexta", "corrigir"], ["Sim, porém para duas pessoas", "corrigir"], ["pode mudar a volta", "corrigir"],
  ["sim, mas muda para sábado", "corrigir"], ["não, coloca mais duas passagens", "corrigir"],
  ["Na verdade, quero cancelar", "outra_intencao"], ["quanto custa a passagem de Cantanhede", "outra_intencao"],
  ["Sim, na verdade quero cancelar", "outra_intencao"],
  ["", "ambiguo"], ["acho que sim", "ambiguo"], ["talvez", "ambiguo"], ["não sei", "ambiguo"], ["sim blabla", "ambiguo"],
];
for (const [texto, esperado] of casos) {
  Deno.test(`classificarResposta: "${texto}" -> ${esperado}`, () => assertEquals(classificarResposta(texto), esperado));
}

Deno.test("só confirmar grava; recusar descarta; o resto vai para a IA", () => {
  assertEquals(decisaoDaResposta("confirmar"), "confirmar");
  assertEquals(decisaoDaResposta("recusar"), "recusar");
  for (const r of ["corrigir", "outra_intencao", "ambiguo"] as const) assertEquals(decisaoDaResposta(r), "interpretar");
});
