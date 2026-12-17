import { assertEquals } from "jsr:@std/assert";
import { conferirSentido } from "./sentidoConferidoPura.ts";

Deno.test("#629 rua com o mesmo nome nas duas cidades, sem cidade dita: pergunta, nunca Ida", () => {
  const lados = { embarque: "ambiguo", desembarque: "desconhecido" } as const;
  assertEquals(conferirSentido({ sentido: "ida" }, lados).veredito, "perguntar");
  assertEquals(conferirSentido({ sentido: "volta" }, lados).veredito, "perguntar");
});

Deno.test("#629 cidade dita resolve o lugar ambíguo", () => {
  const lados = { embarque: "interior", desembarque: "sao_luis", cidadeDita: true } as const;
  assertEquals(conferirSentido({ sentido: "volta" }, lados), { veredito: "certo", sentido: "volta" });
});

Deno.test("#629 embarque numa cidade do caminho saindo para São Luís é Volta", () => {
  const lados = { embarque: "interior", desembarque: "sao_luis", embarqueParada: "miranda" } as const;
  const r = conferirSentido({ sentido: "ida" }, lados);
  assertEquals(r.veredito, "errado");
  assertEquals(r.veredito === "errado" && r.sentidoCerto, "volta");
});

Deno.test("#629 embarque em São Luís com Volta é erro; com Ida é certo", () => {
  const lados = { embarque: "sao_luis", desembarque: "interior" } as const;
  assertEquals(conferirSentido({ sentido: "ida" }, lados).veredito, "certo");
  assertEquals(conferirSentido({ sentido: "volta" }, lados).veredito, "errado");
});

Deno.test("#629 de Cantanhede para Pirapemas é Ida pela ordem das paradas", () => {
  const lados = { embarque: "interior", desembarque: "interior", embarqueParada: "cantanhede", desembarqueParada: "pirapemas" } as const;
  assertEquals(conferirSentido({ sentido: "ida" }, lados).veredito, "certo");
  assertEquals(conferirSentido({ sentido: "volta" }, lados).veredito, "errado");
  const contra = { ...lados, embarqueParada: "pirapemas", desembarqueParada: "cantanhede" } as const;
  assertEquals(conferirSentido({ sentido: "volta" }, contra).veredito, "certo");
});

Deno.test("#629 dois lugares no interior sem paradas, ou nada conhecido: pergunta", () => {
  assertEquals(conferirSentido({ sentido: "ida" }, { embarque: "interior", desembarque: "interior" }).veredito, "perguntar");
  assertEquals(conferirSentido({ sentido: "ida" }, { embarque: "desconhecido", desembarque: "desconhecido" }).veredito, "perguntar");
});

Deno.test("#761 quem desce em São Luís está na Volta, mesmo com a rua repetida ou sem dizer onde sobe", () => {
  for (const embarque of ["ambiguo", "desconhecido"] as const) {
    const lados = { embarque, desembarque: "sao_luis" } as const;
    assertEquals(conferirSentido({ sentido: "volta" }, lados).veredito, "certo");
    assertEquals(conferirSentido({ sentido: "ida" }, lados).veredito, "errado");
  }
});

Deno.test("#761 cidade do caminho sem a outra ponta não prova o sentido", () => {
  const sobe = { embarque: "interior", desembarque: "desconhecido", embarqueParada: "bacabeira" } as const;
  const desce = { embarque: "desconhecido", desembarque: "interior", desembarqueParada: "santa rita" } as const;
  for (const sentido of ["ida", "volta"] as const) {
    assertEquals(conferirSentido({ sentido }, sobe).veredito, "perguntar");
    assertEquals(conferirSentido({ sentido }, desce).veredito, "perguntar");
  }
});

Deno.test("#761 quem desce em Pirapemas está na Ida, mesmo sem dizer onde sobe", () => {
  const lados = { embarque: "ambiguo", desembarque: "interior", desembarqueParada: "pirapemas" } as const;
  assertEquals(conferirSentido({ sentido: "ida" }, lados).veredito, "certo");
  assertEquals(conferirSentido({ sentido: "volta" }, lados).veredito, "errado");
});
