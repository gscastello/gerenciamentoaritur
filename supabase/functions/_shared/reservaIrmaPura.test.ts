import { assertEquals } from "jsr:@std/assert@1";
import { reservaIrma, type ReservaDoDia } from "./reservaIrmaPura.ts";

const dia = "2026-12-10";
const base = { telefone: "5598981110000", nome: "Ana Exemplo", data: dia, direcao: "ida" as const };
const res = (p: Partial<ReservaDoDia> = {}): ReservaDoDia => ({ ...base, ...p });

Deno.test("mesma reserva, mesmo número: ja_existe", () => {
  assertEquals(reservaIrma(base, [res()]).decisao, "ja_existe");
});

Deno.test("mesmo número com e sem o nono dígito: ja_existe", () => {
  assertEquals(reservaIrma(base, [res({ telefone: "559881110000" })]).decisao, "ja_existe");
});

Deno.test("reserva cancelada não conta", () => {
  assertEquals(reservaIrma(base, [res({ status: "cancelada" })]).decisao, "nova");
});

Deno.test("Volta deduzida do par com a Ida já na agenda: não inventa", () => {
  assertEquals(reservaIrma({ ...base, direcao: "volta", inferida: true }, [res()]).decisao, "ja_existe");
});

Deno.test("Volta dita pelo cliente, só a Ida na agenda: é nova", () => {
  assertEquals(reservaIrma({ ...base, direcao: "volta" }, [res()]).decisao, "nova");
});

Deno.test("outro dia: é nova", () => {
  assertEquals(reservaIrma(base, [res({ data: "2026-12-11" })]).decisao, "nova");
});

Deno.test("outro número ligado na ficha: talvez_irma", () => {
  const r = res({ telefone: "5598922220000", nome: "Outro Nome", telefones_ligados: ["559881110000"] });
  assertEquals(reservaIrma(base, [r]).decisao, "talvez_irma");
});

Deno.test("mesmo nome completo em outro número: talvez_irma; nome de uma palavra não", () => {
  const outro = res({ telefone: "5598933330000" });
  assertEquals(reservaIrma(base, [outro]).decisao, "talvez_irma");
  assertEquals(reservaIrma({ ...base, nome: "Ana" }, [res({ telefone: "5598933330000", nome: "Ana" })]).decisao, "nova");
});

Deno.test("sem reservas no dia: nova", () => {
  assertEquals(reservaIrma(base, []).decisao, "nova");
});
