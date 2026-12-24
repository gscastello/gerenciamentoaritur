// supabase/functions/_e2e/casos640.e2e.test.ts
//
// Os 7 casos da issue #640 pela cadeia async INTEIRA do Agendado (simularAgendado → lerEGravar), com banco e
// Chatwoot simulados (stubBanco.ts) e a leitura da IA vinda da "leitura guardada". Dados inventados.
// Rodar: deno test --allow-env supabase/functions/_e2e
import { assert, assertEquals } from "jsr:@std/assert";
import { type Banco, URL_FALSA, usarBanco } from "./stubBanco.ts";

Deno.env.set("SUPABASE_URL", URL_FALSA);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "chave-falsa");
Deno.env.delete("ANTHROPIC_API_KEY");
Deno.env.delete("CHATWOOT_API_TOKEN");
const { simularAgendado } = await import("../_shared/rascunhoReserva.ts");
const { travarCusto } = await import("../_shared/semCusto.ts");
travarCusto(true); // nada de IA: sem leitura guardada, o teste quebra

// deno-lint-ignore no-explicit-any
type Linha = Record<string, any>;
const em = (dia: string, hora: string) => new Date(`${dia}T${hora}:00-03:00`).toISOString();
const PONTOS = [
  ...["busca", "rodoviaria", "retorno", "outro"].map((code, i) => ({ id: `p-${code}`, code, name: code, direction: "ida", active: true, display_order: i })),
  ...["pirapemas", "cantanhede"].map((code, i) => ({ id: `p-${code}`, code, name: code, direction: "volta", active: true, display_order: i })),
];
const BAIRROS = ["Cohama", "Centro", "Rio Grande", "Recanto dos Vinhais"].map((neighborhood) => ({ neighborhood }));
const CLIENTE = { id: "cli-1", name: "Cliente Exemplo", phone: "5598900000001", created_at: "2026-01-01T00:00:00Z" };

type Caso = {
  nome: string;
  falas: { quem: "cliente" | "equipe"; texto: string; em: string }[];
  marcaEm: string;
  leitura: Linha[];
  tabelas?: Record<string, Linha[]>;
  rpc?: Record<string, unknown>;
};

async function rodar(c: Caso) {
  const MARCA = 9999;
  const obs = [
    ...c.falas.map((f, i) => ({ author: f.quem, content: f.texto, created_at: f.em, chatwoot_message_id: 100 + i })),
    { author: "equipe", content: "Agendado ☑️", created_at: c.marcaEm, chatwoot_message_id: MARCA },
  ];
  const banco: Banco = {
    tabelas: {
      route_points: PONTOS,
      neighborhood_pricing: BAIRROS,
      bot_observations: obs,
      bot_leituras_memo: [{ pedidos: c.leitura, divergente: false }],
      customers: [CLIENTE],
      ...c.tabelas,
    },
    rpc: { fn_vagas_para_o_bot: null, ...c.rpc },
  };
  usarBanco(banco);
  return await simularAgendado({ conversationId: null, chatwootConversationId: 1, mensagemId: MARCA, telefone: CLIENTE.phone, marcaEm: c.marcaEm, memoria: true });
}

const resumo = (r: Linha) => ({
  sentido: r.direction,
  ponto: r.route_point_code,
  desce: r.dropoff_location ?? null,
  pendencia: r.pendencia?.codigo ?? null,
  motivo: r.pendencia?.motivo ?? null,
});

const CASOS: Record<string, Caso> = {
  "9439adf0": {
    nome: "Pirapemas/São Luís lido como Ida",
    falas: [{ quem: "cliente", texto: "Ainda tem vaga Pirapemas/ São Luís para amanhã ❓", em: em("2026-03-12", "09:00") }],
    marcaEm: em("2026-03-12", "09:10"),
    leitura: [{ tipo: "passagem", data: "2026-03-13", direcao: "ida", ponto: "busca", bairro: "Centro", endereco: "Praça Exemplo, 10", desembarque: "Pirapemas", quantidade: 1 }],
  },
  "d4d0716e": {
    nome: "'amanhã para São Luís' lido como Ida",
    falas: [{ quem: "cliente", texto: "Vou querer uma amanhã para São Luís.", em: em("2026-03-19", "09:46") }],
    marcaEm: em("2026-03-19", "09:50"),
    leitura: [{ tipo: "passagem", data: "2026-03-20", direcao: "ida", ponto: "outro", endereco: "do lado da delegacia", desembarque: "Pirapemas", quantidade: 1 }],
    // ninguém escreveu a cidade: ela vale pelo costume (#841: cidade lida sem prova sai e vira pergunta)
    rpc: {
      rpc_endereco_de_costume: {
        success: true,
        volta: { route_point_code: "pirapemas", route_point_name: "Pirapemas", neighborhood: null, detail: "do lado da delegacia", dropoff_location: null },
      },
    },
  },
  "5b2533a6": {
    nome: "'ida pra Cantanhede' com embarque em Cantanhede",
    falas: [{ quem: "cliente", texto: "Pode confirmar minha ida pra Cantanhde na segunda, tudo bem?", em: em("2026-03-14", "10:00") }],
    marcaEm: em("2026-03-14", "10:05"),
    leitura: [{ tipo: "passagem", data: "2026-03-16", direcao: "ida", ponto: "outro", endereco: "Cantanhede", desembarque: "Cantanhede", quantidade: 1 }],
    rpc: {
      rpc_endereco_de_costume: {
        success: true,
        ida: { route_point_code: "busca", route_point_name: "Buscar em casa", neighborhood: "Cohama", detail: null, dropoff_location: null },
      },
    },
  },
  "03b88a7f": {
    nome: "a cidade escrita é onde a Volta desce",
    falas: ["Quando chegarem à Cantanhede, encosta na Mercearia Exemplo, por favor", "Agenda minha passagem de amanhã, por favor!", "Do mesmo modo"]
      .map((texto) => ({ quem: "cliente" as const, texto, em: em("2026-03-21", "06:32") })),
    marcaEm: em("2026-03-21", "06:40"),
    leitura: [{ tipo: "passagem", data: "2026-03-22", direcao: "volta", cidade_dita: "pirapemas", ponto: "pirapemas", endereco: "Rua Exemplo", desembarque: "Cantanhede, Mercearia Exemplo", quantidade: 1 }],
  },
  "45a4e9c0": {
    nome: "pedido de ontem, já viajado, não decide o sentido de hoje",
    falas: [
      { quem: "cliente", texto: "queria reservar uma passagem pra São Luís aqui de pirapemas", em: em("2026-03-10", "20:49") },
      { quem: "cliente", texto: "rua Exemplo n 1", em: em("2026-03-10", "20:53") },
      { quem: "cliente", texto: "queria reservar 3 vagas pra amanhã", em: em("2026-03-11", "13:46") },
      { quem: "cliente", texto: "vou esperar na entrada da vila Itamar", em: em("2026-03-11", "13:47") },
    ],
    marcaEm: em("2026-03-11", "15:10"),
    leitura: [{ tipo: "passagem", data: "2026-03-12", direcao: "ida", ponto: "outro", endereco: "entrada da Vila Itamar", quantidade: 3 }],
    tabelas: {
      reservations: [{ created_at: em("2026-03-10", "21:00"), status: "confirmada", dropoff_location: null, trips: { trip_date: "2026-03-11", direction: "volta" } }],
    },
  },
  "530da78e": {
    nome: "o 'hoje' da encomenda não é o dia das passagens",
    falas: [
      { quem: "cliente", texto: "Pra pegar hoje a encomenda", em: em("2026-03-16", "10:44") },
      { quem: "cliente", texto: "Eu já quero marcar duas passagens", em: em("2026-03-16", "16:08") },
      { quem: "cliente", texto: "Daqui de São Luís pra Pirapemas", em: em("2026-03-16", "16:09") },
    ],
    marcaEm: em("2026-03-16", "17:53"),
    leitura: [{ tipo: "passagem", data: null, direcao: "ida", ponto: "busca", bairro: "Recanto dos Vinhais", quantidade: 2 }],
  },
  "487b5b13": {
    nome: "rua forte em Pirapemas e lugar fraco em São Luís",
    falas: [
      { quem: "cliente", texto: "quero 2 passagens pro domingo", em: em("2026-03-20", "10:00") },
      { quem: "cliente", texto: "Rua Exemplo, ao lado da casa 7", em: em("2026-03-20", "10:01") },
    ],
    marcaEm: em("2026-03-20", "10:10"),
    leitura: [{ tipo: "passagem", data: "2026-03-22", direcao: "ida", ponto: "busca", endereco: "Rua Exemplo, ao lado da casa 7", quantidade: 2 }],
    rpc: {
      fn_lugares_no_texto: [{ tipo: "rua", nome: "Rua Exemplo", em_pirapemas: true, em_cantanhede: false, reservas_pirapemas: 9, reservas_cantanhede: 0 }],
      fn_bairro_pelo_endereco: [{ bairro: "Rio Grande", lugar: "Rua Exemplo", tipo: "rua", ocorrencias: 1, confirmado: false, fonte: "reservas" }],
    },
  },
};

for (const [id, caso] of Object.entries(CASOS)) {
  Deno.test({
    name: `#640 ponta a ponta (${id}): ${caso.nome}`,
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      const r = await rodar(caso);
      const lido = { planejadas: r.planejadas.map(resumo), motivos: r.motivos };
      if (Deno.env.get("MOSTRAR")) console.log(JSON.stringify({ caso: id, ...lido }));
      const [p] = lido.planejadas;
      switch (id) {
        case "9439adf0":
        case "d4d0716e":
          assertEquals([p?.sentido, p?.ponto, p?.desce], ["volta", "pirapemas", null]);
          assert(!/desembarque .* interior/.test(String(p?.motivo)));
          break;
        case "5b2533a6":
          assertEquals([p?.sentido, p?.ponto], ["ida", "busca"]);
          assert(!/embarque .* interior/.test(String(p?.motivo)));
          break;
        case "03b88a7f":
          assertEquals([p?.sentido, p?.ponto], ["volta", "pirapemas"]);
          assert(!/não bate/.test(String(p?.motivo)));
          break;
        case "45a4e9c0":
          assertEquals([p?.sentido, p?.ponto], ["ida", "outro"]);
          assert(!/não bate/.test(String(p?.motivo)));
          break;
        case "530da78e":
          assertEquals(lido.planejadas.length, 0);
          assert(lido.motivos.includes("sem_data"));
          break;
        case "487b5b13":
          // ruas repetem: com qualquer lugar de São Luís o bot PERGUNTA, não vira Volta calado
          assertEquals([p?.sentido, p?.pendencia], ["ida", "onde_embarca"]);
          break;
      }
    },
  });
}
