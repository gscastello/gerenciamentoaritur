// Botões "Confirmar / Corrigir" do resumo (issue #823; spec atendente-unico §4.2). Puro: sem rede nem banco.
// Chatwoot (WhatsApp Cloud): content_type "input_select" + content_attributes.items [{title,value}]; até 3 itens
// viram botões de resposta. O clique volta como TEXTO igual ao título (message_content do Chatwoot), então o
// código que lê "sim"/correção é o mesmo: a IA interpreta, o código confere.
import { variantesTelefone } from "./telefone.ts";

export type ConfigBotoes = { ativo?: boolean; numeros?: string[] } | null | undefined;

/** Títulos de botão do WhatsApp: até 20 caracteres. */
export const BOTOES_DO_RESUMO = [
  { title: "Sim, confirmar", value: "confirmar" },
  { title: "Corrigir", value: "corrigir" },
];

/** Desligado por padrão; ligado, só para os números da lista de teste da equipe (com ou sem o nono dígito). */
export function botoesValem(cfg: ConfigBotoes, telefone: string, testeDaEquipe = false): boolean {
  // número de teste da equipe (issue #825): recebe os botões, a menos que a flag esteja desligada de propósito
  if (testeDaEquipe) return cfg?.ativo !== false;
  if (cfg?.ativo !== true || !Array.isArray(cfg.numeros)) return false;
  const dele = new Set(variantesTelefone(telefone));
  return cfg.numeros.some((n) => variantesTelefone(String(n)).some((v) => dele.has(v)));
}

/** Corpo da mensagem interativa para a API do Chatwoot. */
export function corpoDeBotoes(content: string, itens = BOTOES_DO_RESUMO) {
  return { content, message_type: "outgoing", content_type: "input_select", content_attributes: { items: itens.slice(0, 3) } };
}
