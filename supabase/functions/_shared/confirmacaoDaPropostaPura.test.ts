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

import { falaDosResultados, perguntaQualProposta } from "./confirmacaoDaPropostaPura.ts";
Deno.test("A4: com mais de uma pendente o sim não decide; com uma, segue", () => {
  assertEquals(perguntaQualProposta([{ resumo: "a" }]), null);
  assertEquals(perguntaQualProposta([]), null);
  const f = perguntaQualProposta([{ resumo: "Reservar 2 para ida\ndetalhe" }, { resumo: "Cancelar a de amanhã" }])!;
  assertEquals(f.includes("não gravei nenhum") && f.includes("1: Reservar 2 para ida") && f.includes("2: Cancelar a de amanhã") && !f.includes("detalhe"), true);
});
Deno.test("A4: sucesso parcial nunca é escondido", () => {
  assertEquals(falaDosResultados([{ ok: true, mensagem: "A gravada." }, { ok: false, mensagem: "B falhou." }]), "Gravei só parte. Gravado: A gravada. Não gravado: B falhou.");
  assertEquals(falaDosResultados([{ ok: true, mensagem: "A." }]), "Feito. A.");
  assertEquals(falaDosResultados([{ ok: false, mensagem: "B." }]), "Não consegui gravar. B.");
});
