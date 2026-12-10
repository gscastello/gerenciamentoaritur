import { assertEquals } from "jsr:@std/assert@1";
import { conferirLugar, lugaresConhecidos, type Equivalencia } from "./lugarConhecidoPura.ts";

// Equivalências de teste (lugares públicos da rota); em produção chegam do banco.
const EQ: Equivalencia[] = [
  { nomes: ["Tirirical"], tipo: "ponto", ponto: "Retorno", buscaEmCasa: false },
  { nomes: ["Maracanã", "Oleama"], tipo: "outros", ponto: "BR-135 (Outros)", buscaEmCasa: false },
  { nomes: ["Jardim Botânico", "Botânico"], tipo: "bairro_cidade", cidade: "Cantanhede", buscaEmCasa: true },
];

Deno.test("#631: acha lugar conhecido sem acento e o nome mais longo vence", () => {
  const r = lugaresConhecidos("vou subir no jardim botanico, perto do tirirical", EQ);
  assertEquals(r.map((l) => l.nome).sort(), ["jardim botanico", "tirirical"]);
  assertEquals(lugaresConhecidos("maracanazinho", EQ), []); // palavra inteira
});

Deno.test("#631: bairro que é ponto Retorno não vira busca em casa", () => {
  const r = conferirLugar({ textoDoEmbarque: "Tirirical", ponto: null, buscaEmCasa: true }, EQ);
  assertEquals(r, { ok: false, motivo: "busca_em_casa_de_lugar_conhecido", lugar: "tirirical", pontoSugerido: "Retorno" });
});

Deno.test("#631: trecho da BR em Outros reprova ponto errado e aceita o certo", () => {
  const errado = conferirLugar({ textoDoEmbarque: "Oleama", ponto: "Rodoviária", buscaEmCasa: false }, EQ);
  assertEquals(errado.ok, false);
  assertEquals(conferirLugar({ textoDoEmbarque: "Oleama", ponto: "BR-135 (Outros)", buscaEmCasa: false }, EQ), { ok: true });
});

Deno.test("#631: bairro de cidade do interior com busca em casa passa; texto sem lugar conhecido passa", () => {
  assertEquals(conferirLugar({ textoDoEmbarque: "Jardim Botânico", ponto: null, buscaEmCasa: true }, EQ), { ok: true });
  assertEquals(conferirLugar({ textoDoEmbarque: "Rua das Flores 10", ponto: null, buscaEmCasa: true }, EQ), { ok: true });
});
