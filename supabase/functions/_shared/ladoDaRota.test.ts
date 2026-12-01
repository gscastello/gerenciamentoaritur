import { assert, assertEquals } from "jsr:@std/assert";
import {
  buscaSemEndereco,
  ladoEscrito,
  ladoPelaBase,
  lugaresContraOSentido,
  paradaDoInterior,
  pontoCorrigidoPorProva,
  pontoFixoContraOEndereco,
} from "./ladoDaRota.ts";

Deno.test("#545 encomenda: São Luís e interior do lado certo conforme o sentido", () => {
  const enc = (direction: string, pickup_detail: string, dropoff_location: string) =>
    lugaresContraOSentido({ type: "encomenda", direction, route_point_code: null, pickup_detail, dropoff_location });
  // Volta: coleta no interior, entrega em São Luís
  assertEquals(enc("volta", "Rua Exemplo 10, Pirapemas", "Retorno, São Luís"), null);
  assert(enc("volta", "Rua Exemplo 10, São Luís", "Rua Exemplo 5, Pirapemas"));
  // Ida: o inverso
  assertEquals(enc("ida", "Avenida Exemplo 1, São Luís", "Rua Exemplo 2, Cantanhede"), null);
  assert(enc("ida", "Rua Exemplo 2, Cantanhede", "Retorno, São Luís"));
});

Deno.test("#545 ponto Rodoviária/Retorno com endereço de casa na Ida, e 'retorno do <local da BR>'", () => {
  const locais = ["Maracanã", "Oleama"];
  const ida = (ponto: string) => ({ direction: "ida", route_point_code: ponto });
  assert(pontoFixoContraOEndereco(ida("rodoviaria"), ["amanhã cedo", "Rua Exemplo 45, bloco 2"], locais));
  assert(pontoFixoContraOEndereco(ida("retorno"), ["me pega no retorno do Maracanã amanhã"], locais));
  // o cliente disse o ponto, o endereço é do interior (desembarque), ou é Volta: não barra
  assertEquals(pontoFixoContraOEndereco(ida("rodoviaria"), ["Rua Exemplo 45", "vou pela rodoviária"], locais), null);
  assertEquals(pontoFixoContraOEndereco(ida("retorno"), ["amanhã", "Rua Exemplo 45, Pirapemas"], locais), null);
  assertEquals(pontoFixoContraOEndereco(ida("retorno"), ["fico esperando no retorno amanhã"], locais), null);
  assertEquals(pontoFixoContraOEndereco({ direction: "volta", route_point_code: "pirapemas" }, ["Rua Exemplo 45"], locais), null);
});

Deno.test("#556 o ponto fixo só vale dito na fala do endereço de casa ou depois", () => {
  const locais = ["Maracanã", "Oleama"];
  const ida = (ponto: string) => ({ direction: "ida", route_point_code: ponto });
  // "na rodoviária" dito antes (sobre outra pessoa) não salva o endereço de casa
  assert(pontoFixoContraOEndereco(ida("rodoviaria"), ["ele tá na rodoviária", "amanhã", "Rua Exemplo 45, bloco 2 ap 101"], locais));
  // endereço e depois o ponto: passa
  assertEquals(pontoFixoContraOEndereco(ida("rodoviaria"), ["Rua Exemplo 45, bloco 2", "me espera na rodoviária"], locais), null);
  // a chegada é o destino, não casa
  assertEquals(pontoFixoContraOEndereco(ida("rodoviaria"), ["a chegada é na rua Exemplo 11"], locais), null);
});

Deno.test("#556 busca em casa sem endereço", () => {
  const r = (o: Record<string, string | null>) => ({ direction: "ida", route_point_code: "busca", pickup_neighborhood: null, ...o });
  assert(buscaSemEndereco(r({ pickup_detail: null })));
  assert(buscaSemEndereco(r({ pickup_detail: "a confirmar" })));
  assert(buscaSemEndereco(r({ pickup_detail: "Endereço a confirmar" })));
  assert(buscaSemEndereco(r({ pickup_detail: "<UNKNOWN>" })));
  assert(buscaSemEndereco(r({ pickup_detail: "unknown" })));
  assertEquals(buscaSemEndereco(r({ pickup_detail: null, pickup_neighborhood: "Turu" })), null);
  assertEquals(buscaSemEndereco(r({ pickup_detail: "Rua Exemplo 10" })), null);
  assertEquals(buscaSemEndereco(r({ pickup_detail: null, route_point_code: "retorno" })), null);
  assertEquals(buscaSemEndereco(r({ pickup_detail: null, direction: "volta" })), null);
});

Deno.test("#556 ponto corrigido só com prova literal", () => {
  const locais = ["Maracanã", "Oleama"];
  const busca = (pickup_detail: string) => ({ route_point_code: "busca", pickup_detail, pickup_neighborhood: null });
  assertEquals(pontoCorrigidoPorProva(busca("Retorno das Vans"), ["me espera no retorno das vans"], locais), {
    route_point_code: "retorno",
    pickup_detail: "Retorno das Vans",
  });
  assertEquals(pontoCorrigidoPorProva(busca("Rodoviária"), ["vou pela rodoviária"], locais), {
    route_point_code: "rodoviaria",
    pickup_detail: "Rodoviária",
  });
  assertEquals(pontoCorrigidoPorProva({ route_point_code: "retorno", pickup_detail: "Retorno das Vans" }, ["me pega no retorno do Maracanã"], locais), {
    route_point_code: "outro",
    pickup_detail: "BR - Maracanã",
  });
  // sem prova: o cliente não escreveu o ponto, o embarque não é ponto fixo, ou retorno comum
  assertEquals(pontoCorrigidoPorProva(busca("Retorno das Vans"), ["me busca em casa"], locais), null);
  assertEquals(pontoCorrigidoPorProva(busca("Rua Exemplo 10"), ["vou pela rodoviária"], locais), null);
  assertEquals(pontoCorrigidoPorProva({ route_point_code: "retorno", pickup_detail: "Retorno das Vans" }, ["fico esperando no retorno"], locais), null);
});

const ctx = {
  bairros: [{ neighborhood: "Cohatrac" }, { neighborhood: "Estrada da Maioba" }, { neighborhood: "Centro" }, { neighborhood: "Turu" }],
  locaisDeOutros: ["Estiva", "Pedrinhas", "Vila Itamar"],
};

Deno.test("#426 de que lado da rota é o lugar", () => {
  assertEquals(ladoEscrito("Retorno das Vans", ctx), "sao_luis");
  assertEquals(ladoEscrito("Aeroporto de São Luís", ctx), "sao_luis");
  assertEquals(ladoEscrito("entrada da Vila Itamar, perto da PRF", ctx), "sao_luis");
  assertEquals(ladoEscrito("Condomínio Belleville, Estrada da Maioba", ctx), "sao_luis");
  assertEquals(ladoEscrito("Cohatrac", ctx), "sao_luis");
  assertEquals(ladoEscrito("Rua Newton Belo 233 - Centro, Pirapemas", ctx), "interior");
  assertEquals(ladoEscrito("Rodoviária de Miranda", ctx), "interior");
  assertEquals(ladoEscrito("Praça da Cruz, Cantanhede", ctx), "interior");
  // nome de rua e de residencial não é a cidade; bairro genérico e rua com nome de bairro não decidem
  assertEquals(ladoEscrito("Rua Santa Rita de Cássia, 28", ctx), null);
  assertEquals(ladoEscrito("Residencial Pirapemas", ctx), null);
  assertEquals(ladoEscrito("Centro", ctx), null);
  assertEquals(ladoEscrito("rua do Turu, perto da padaria", ctx), null);
  // os dois lados: não decide
  assertEquals(ladoEscrito("Pirapemas, saída pra São Luís", ctx), null);
  assertEquals(paradaDoInterior("perto da igreja de Campestre"), "campestre");
  assertEquals(ladoPelaBase({ interiorForte: true, saoLuisNaMemoria: false }), "interior");
  assertEquals(ladoPelaBase({ interiorForte: true, saoLuisNaMemoria: true }), null);
});

Deno.test("#426 embarque/desembarque que não combinam com o sentido", () => {
  // caso real: "Aguardo vcs no retorno" lançado como Volta saindo de Pirapemas
  assert(lugaresContraOSentido({ direction: "volta", route_point_code: "pirapemas", pickup_detail: "Retorno das Vans" }, ctx));
  // Volta com ponto da Ida
  assert(lugaresContraOSentido({ direction: "volta", route_point_code: "retorno" }, ctx));
  // Ida "busca em casa" num endereço de Pirapemas
  assert(lugaresContraOSentido({ direction: "ida", route_point_code: "busca", pickup_detail: "Rua Newton Belo, Pirapemas" }, ctx));
  // Ida com o ponto da Volta
  assert(lugaresContraOSentido({ direction: "ida", route_point_code: "cantanhede" }, ctx));
  // Ida que desce em São Luís (sinal forte)
  assert(lugaresContraOSentido({ direction: "ida", route_point_code: "busca", pickup_neighborhood: "Turu", dropoff_location: "Rodoviária de São Luís" }, ctx));
  // nome de bairro de São Luís sozinho NÃO trava: existe no interior também ("Bairro São Francisco")
  assertEquals(lugaresContraOSentido({ direction: "volta", route_point_code: "pirapemas", pickup_detail: "Pira Lanches, Bairro Estrada da Maioba" }, ctx), null);
  assertEquals(lugaresContraOSentido({ direction: "ida", route_point_code: "busca", pickup_neighborhood: "Turu", dropoff_location: "Cohatrac" }, ctx), null);

  // o que combina passa
  assertEquals(lugaresContraOSentido({ direction: "ida", route_point_code: "retorno", pickup_detail: "Retorno das Vans", dropoff_location: "Pirapemas" }, ctx), null);
  assertEquals(lugaresContraOSentido({ direction: "ida", route_point_code: "busca", pickup_neighborhood: "Cohatrac", pickup_detail: "Rua 10" }, ctx), null);
  assertEquals(lugaresContraOSentido({ direction: "volta", route_point_code: "pirapemas", pickup_detail: "Rua do Sol", dropoff_location: "Rodoviária" }, ctx), null);
  assertEquals(lugaresContraOSentido({ direction: "ida", route_point_code: "outro", pickup_detail: "Estiva (BR)", dropoff_location: "Cantanhede" }, ctx), null);
  // entre cidades do interior vale a ordem das paradas
  assertEquals(lugaresContraOSentido({ direction: "ida", route_point_code: "outro", pickup_detail: "Cantanhede, Praça da Cruz", dropoff_location: "Pirapemas" }, ctx), null);
  // ...mas nunca com o ponto "busca" (buscar em casa é em São Luís): Ida de Cantanhede pra Pirapemas não é busca
  assert(lugaresContraOSentido({ direction: "ida", route_point_code: "busca", pickup_detail: "Cantanhede", dropoff_location: "Pirapemas" }, ctx));
  assert(lugaresContraOSentido({ direction: "ida", route_point_code: "busca", pickup_neighborhood: "Pirapemas", dropoff_location: "Pirapemas" }, ctx));
  // Volta com busca já trava pelo ponto (busca é São Luís)
  assert(lugaresContraOSentido({ direction: "volta", route_point_code: "busca", pickup_detail: "Rua do Sol, Pirapemas" }, ctx));
  assertEquals(lugaresContraOSentido({ direction: "volta", route_point_code: "pirapemas", pickup_detail: "Rua do Sol", dropoff_location: "Rodoviária de Miranda" }, ctx), null);
  assert(lugaresContraOSentido({ direction: "volta", route_point_code: "cantanhede", pickup_detail: "Praça da Cruz", dropoff_location: "Pirapemas" }, ctx));
  // "rodoviária" escrita não decide (Cantanhede tem); bairro de São Luís + cidade no texto: os dois lados
  assertEquals(lugaresContraOSentido({ direction: "volta", route_point_code: "cantanhede", pickup_detail: "Rua do Matadouro 20 — Rodoviária" }, ctx), null);
  assertEquals(lugaresContraOSentido({ direction: "ida", route_point_code: "busca", pickup_neighborhood: "Cohatrac", pickup_detail: "Rua do Pêssego, 29 — Cantanhede" }, ctx), null);
  // encomenda segue a mesma regra (issue #545); lado que a base de lugares resolveu vence o texto
  assert(lugaresContraOSentido({ type: "encomenda", direction: "volta", route_point_code: null, pickup_detail: "Retorno" }, ctx));
  assert(lugaresContraOSentido({ direction: "ida", route_point_code: "busca", pickup_detail: "Avenida Exemplo, 1025" }, { ...ctx, ladoDoEmbarque: "interior" }));
});

Deno.test("#426 'Jardim Araçagy, Cohatrac': o bairro é o pedaço escrito, não o nome do lugar", async () => {
  const { bairroForaDoNomeComposto } = await import("./rascunhoPuro.ts");
  const tabela = [{ neighborhood: "Araçagy" }, { neighborhood: "Cohatrac" }, { neighborhood: "Turu" }];
  assertEquals(bairroForaDoNomeComposto("Araçagy", ["Jardim aracagy, Cohatrac\nPróximo a arena, kit net azul"], tabela)?.neighborhood, "Cohatrac");
  // escreveu o bairro sozinho: vale o lido
  assertEquals(bairroForaDoNomeComposto("Araçagy", ["Rua 5, Araçagy"], tabela), null);
  // nome composto sem outro bairro: não mexe
  assertEquals(bairroForaDoNomeComposto("Turu", ["Jardim Turu, Rua N, casa 32"], tabela), null);
});

Deno.test("#530: Pirapemas até Cantanhede é extra; em pé só no ônibus e nos trechos curtos", async () => {
  const { trechoCurto } = await import("./ladoDaRota.ts");
  const t = (ponto: string, para: string, cap: number | null = 31, direction = "volta") =>
    trechoCurto({ direction, route_point_code: ponto, pickup_detail: "Rua do Exemplo", dropoff_location: para }, cap);
  assertEquals(t("pirapemas", "Cantanhede, na praça"), { extra: true, emPe: true });
  assertEquals(t("pirapemas", "Cantanhede", 15), { extra: true, emPe: false });
  assertEquals(t("cantanhede", "Miranda do Norte"), { extra: false, emPe: true });
  assertEquals(t("pirapemas", "Matões do Norte", 15), { extra: false, emPe: false });
  assertEquals(t("pirapemas", "Entroncamento"), { extra: false, emPe: false });
  assertEquals(t("pirapemas", "São Luís"), { extra: false, emPe: false });
  assertEquals(t("busca", "Cantanhede", 31, "ida"), { extra: false, emPe: false });
});

Deno.test("#530: no máximo 5 passageiros em pé", async () => {
  const { cabeEmPe } = await import("./ladoDaRota.ts");
  assertEquals([cabeEmPe(0, 5), cabeEmPe(4, 1), cabeEmPe(4, 2), cabeEmPe(5, 1), cabeEmPe(Number.POSITIVE_INFINITY, 1)], [true, true, false, false, false]);
});

Deno.test("#591: Outros com embarque no Retorno das Vans e o cliente dizendo o retorno vira o ponto Retorno", () => {
  const locais = ["Maracanã", "Vila Itamar"];
  const outro = (pickup_detail: string) => ({ route_point_code: "outro", pickup_detail, pickup_neighborhood: null });
  assertEquals(pontoCorrigidoPorProva(outro("Retorno das Vans"), ["[áudio: ela vai encontrar vocês no retorno, tá bom?]"], locais), {
    route_point_code: "retorno",
    pickup_detail: "Retorno das Vans",
  });
  // retorno de um local da BR continua Outros; sem o cliente dizer o ponto, não muda
  assertEquals(pontoCorrigidoPorProva(outro("Retorno das Vans"), ["me pega no retorno do Maracanã"], locais), null);
  assertEquals(pontoCorrigidoPorProva(outro("Retorno das Vans"), ["amanhã cedo"], locais), null);
  assertEquals(pontoCorrigidoPorProva(outro("BR - Maracanã"), ["fico no retorno"], locais), null);
});
