// supabase/functions/_shared/botContext.ts
//
// Contexto da conversa em atendimento, disponível pra qualquer camada sem
// ter que passar parâmetro por todo o motor de reservas (que foi escrito
// com o telefone como único identificador). Escopo por requisição via
// AsyncLocalStorage — o isolate da Edge Function atende várias conversas
// ao mesmo tempo, então uma variável global misturaria uma com a outra.

import { AsyncLocalStorage } from "node:async_hooks";

export type BotContext = {
  /** id da conversa no Chatwoot (pra onde as respostas vão). */
  chatwootConversationId: number;
  /** id da linha em whatsapp_conversations. */
  conversationId: string;
  /** Modo sombra: respostas viram nota privada e nada é gravado no negócio. */
  shadow: boolean;
  /** Teste do dono (nota "#testar", issue #278): resposta em nota privada de TESTE, fora do histórico e do aprendizado. */
  teste?: boolean;
  /** Piloto do atendente de IA (issue #537): cada turno é registrado e pode parar o piloto. */
  piloto?: boolean;
  /** Número de teste da equipe (settings.numeros_de_teste, issue #825): a reserva sai marcada e os botões podem sair. */
  testeEquipe?: boolean;
};

const storage = new AsyncLocalStorage<BotContext>();

export function runWithBotContext<T>(ctx: BotContext, fn: () => Promise<T>): Promise<T> {
  return storage.run(ctx, fn);
}

export function getBotContext(): BotContext | undefined {
  return storage.getStore();
}
