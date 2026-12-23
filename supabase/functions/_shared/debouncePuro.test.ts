import { assertEquals } from "jsr:@std/assert";
import { deveCeder, donoDaTrava, janelaDaEspera, passoDaTrava, primeiraPendenteMs, tetoDaEspera, TRAVA_ESPERA_MAX_MS, TRAVA_TTL_SEG } from "./debouncePuro.ts";

Deno.test("janela: padrão 5000 igual ao de hoje; valor válido vale; lixo volta ao padrão", () => {
  assertEquals(janelaDaEspera(undefined), 5000);
  assertEquals(janelaDaEspera(""), 5000);
  assertEquals(janelaDaEspera("8000"), 8000);
  assertEquals(janelaDaEspera("0"), 0);
  assertEquals(janelaDaEspera("abc"), 5000);
  assertEquals(janelaDaEspera("-1"), 5000);
  assertEquals(janelaDaEspera("999999"), 5000);
});
Deno.test("teto: fator >=1 multiplica; vazio/0/inválido = sem teto", () => {
  assertEquals(tetoDaEspera(5000, "3"), 15000);
  assertEquals(tetoDaEspera(5000, undefined), Infinity);
  assertEquals(tetoDaEspera(5000, "0"), Infinity);
  assertEquals(tetoDaEspera(5000, "x"), Infinity);
});
Deno.test("primeira pendente: início da sequência final do cliente", () => {
  const h = [
    { quem: "cliente", em: "2026-12-23T10:00:00Z" },
    { quem: "equipe", em: "2026-12-23T10:01:00Z" },
    { quem: "cliente", em: "2026-12-23T10:02:00Z" },
    { quem: "cliente", em: "2026-12-23T10:02:04Z" },
  ];
  assertEquals(primeiraPendenteMs(h), Date.parse("2026-12-23T10:02:00Z"));
  assertEquals(primeiraPendenteMs([{ quem: "equipe", em: "2026-12-23T10:00:00Z" }]), null);
  assertEquals(primeiraPendenteMs([]), null);
});
Deno.test("ceder: sem mensagem nova nunca cede; com nova cede até o teto; sem teto sempre cede", () => {
  const base = { primeiraPendenteMs: 1000, tetoMs: 15000 };
  assertEquals(deveCeder({ ...base, chegouMaisNova: false, agoraMs: 99999 }), false);
  assertEquals(deveCeder({ ...base, chegouMaisNova: true, agoraMs: 10000 }), true);
  assertEquals(deveCeder({ ...base, chegouMaisNova: true, agoraMs: 16000 }), false);
  assertEquals(deveCeder({ ...base, chegouMaisNova: true, agoraMs: 999999, tetoMs: Infinity }), true);
  assertEquals(deveCeder({ chegouMaisNova: true, agoraMs: 5, primeiraPendenteMs: null, tetoMs: 10 }), true);
});

Deno.test("#841 trava por conversa: pegou responde; ocupada espera até o prazo; RPC falhou segue sem trava", () => {
  assertEquals(passoDaTrava({ pegou: true, esperadoMs: 0 }), "responder");
  assertEquals(passoDaTrava({ pegou: false, esperadoMs: 0 }), "esperar");
  assertEquals(passoDaTrava({ pegou: false, esperadoMs: TRAVA_ESPERA_MAX_MS - 1 }), "esperar");
  assertEquals(passoDaTrava({ pegou: false, esperadoMs: TRAVA_ESPERA_MAX_MS }), "desistir");
  assertEquals(passoDaTrava({ pegou: null, esperadoMs: 0 }), "sem_trava");
  assertEquals(donoDaTrava(42), "msg:42");
  // quem espera passa do prazo da trava: a de um processador que morreu já expirou
  assertEquals(TRAVA_ESPERA_MAX_MS > TRAVA_TTL_SEG * 1000, true);
});
