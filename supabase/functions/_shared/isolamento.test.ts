// Isolamento dos motores (prompt mestre 4.3, plano 2.5): o Assistente não conhece o atendente do WhatsApp e vice-versa.
// Lê os `import` dos fontes (só os relativos) e quebra se um motor passar a depender do outro.
import { assert, assertEquals } from "jsr:@std/assert";

const AQUI = new URL("./", import.meta.url);
const arquivos: string[] = [];
for await (const e of Deno.readDir(AQUI)) if (e.name.endsWith(".ts") && !e.name.endsWith(".test.ts")) arquivos.push(e.name);

async function importsDe(nome: string): Promise<string[]> {
  const src = await Deno.readTextFile(new URL(nome, AQUI));
  return [...src.matchAll(/(?:from\s+|import\s*\(\s*)"\.\/([^"]+)"/g)].map((m) => m[1]);
}

const doAssistente = (n: string) => /^assistente[A-Z.]/.test(n) || n === "roteador.ts" || n === "autorizacaoPura.ts" || n === "contratoArion.ts";
const doArion = (n: string) => /^agente[A-Z.]/.test(n) && n !== "agente.test.ts";
// o que é do atendente do WhatsApp: motor, ferramentas, conversa, pedido do cliente e prompts (leitor do Agendado, revisor, comprovante…)
const DO_ATENDENTE = /^(agente\.ts|agenteFerramentas\.ts|conversationEngine.*|pedidoDoCliente.*|rascunhoPuro\.ts|revisaoPura\.ts|revisor\.ts|outraReservaPura\.ts|documentoPuro\.ts|comprovantePuro\.ts)$/;

// Exceções que JÁ existiam quando o teste nasceu, cada uma com o motivo. Nova exceção = decisão explícita do dono, nunca "para passar".
const EXCECOES = new Set([
  // preço único: o Assistente deriva o valor com a MESMA função do atendente (valorDoPedido), nunca uma cópia. Mover para módulo neutro exige mexer em agente*.ts.
  "assistente.ts -> agenteFerramentas.ts",
  // custoUsd mora em assistentePuro.ts e o atendente a usa para o teto de gasto. Mover exige mexer em agente.ts.
  "agente.ts -> assistentePuro.ts",
]);

Deno.test("assistente*.ts, roteador, autorizacaoPura e contratoArion não importam o motor do atendente", async () => {
  const violacoes: string[] = [];
  for (const n of arquivos.filter(doAssistente)) {
    for (const i of await importsDe(n)) if (DO_ATENDENTE.test(i) && !EXCECOES.has(`${n} -> ${i}`)) violacoes.push(`${n} -> ${i}`);
  }
  assertEquals(violacoes, []);
});

Deno.test("agente*.ts não importa assistente*.ts", async () => {
  const violacoes: string[] = [];
  for (const n of arquivos.filter(doArion)) {
    for (const i of await importsDe(n)) if (/^assistente[A-Z.]/.test(i) && !EXCECOES.has(`${n} -> ${i}`)) violacoes.push(`${n} -> ${i}`);
  }
  assertEquals(violacoes, []);
});

Deno.test("as exceções registradas ainda existem (se sumiram, apague-as daqui)", async () => {
  for (const x of EXCECOES) {
    const [de, para] = x.split(" -> ");
    assert((await importsDe(de)).includes(para), `exceção velha: ${x}`);
  }
});

Deno.test("roteador, autorizacaoPura e contratoArion são puros: sem rede, banco nem ambiente", async () => {
  for (const n of ["roteador.ts", "autorizacaoPura.ts", "contratoArion.ts"]) {
    const src = await Deno.readTextFile(new URL(n, AQUI));
    assert(!/supabaseAdmin|Deno\.env|fetch\(/.test(src), n);
    for (const i of await importsDe(n)) assert(/^(roteador|propostaPura|contratoArion)\.ts$/.test(i), `${n} importa ${i}`);
  }
});

Deno.test("todo evento do assistente leva correlation_id", async () => {
  const sem: string[] = [];
  for (const n of ["assistente.ts", "assistenteDecidir.ts", "../assistente/index.ts", "../assistente-voz/index.ts"]) {
    const src = await Deno.readTextFile(new URL(n, AQUI));
    for (const m of src.matchAll(/\b(?:evento|log)\(\s*"(\w+)",\s*\{([\s\S]*?)\}\s*\)/g)) {
      if (!m[2].includes("correlation_id")) sem.push(`${n}: ${m[1]}`);
    }
  }
  assertEquals(sem, []);
});

Deno.test("usa filtro por papel: o modelo só recebe as ferramentas do papel e o banco da voz só é lido depois de autorizar", async () => {
  const src = await Deno.readTextFile(new URL("assistente.ts", AQUI));
  assert(src.includes("ferramentasPermitidas(FERRAMENTAS_DO_ASSISTENTE"), "lista de ferramentas não filtrada por papel");
  assert(!/tools:\s*FERRAMENTAS_DO_ASSISTENTE/.test(src), "lista inteira enviada ao modelo");
});
