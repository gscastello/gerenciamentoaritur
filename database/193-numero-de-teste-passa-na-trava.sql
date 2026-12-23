-- #845: o número de teste da equipe (settings.numeros_de_teste, #825) passa na trava do banco em modo sombra.
-- Antes só fn_piloto_vale valia: o modelo rodava e a resposta era barrada com "modo sombra: o bot só observa".
create or replace function public.fn_telefone_de_teste(p_phone text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1
    from settings s, jsonb_array_elements_text(coalesce(s.value->'numeros', '[]'::jsonb)) n(num)
    where s.key = 'numeros_de_teste'
      and fn_variantes_telefone(n.num) && fn_variantes_telefone(p_phone)
  );
$$;
revoke all on function public.fn_telefone_de_teste(text) from public, anon, authenticated;

create or replace function public.fn_bot_pode_agir(p_conversation_id uuid) returns text
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_conv   whatsapp_conversations%rowtype;
  v_ligado boolean;
  v_teste  boolean;
begin
  select * into v_conv from whatsapp_conversations where id = p_conversation_id and deleted_at is null for share;
  if not found then return 'conversa não encontrada'; end if;
  if fn_effective_attendance_mode(p_conversation_id) <> 'ia' then
    return 'conversa em atendimento humano';
  end if;
  v_teste := coalesce(fn_telefone_de_teste(v_conv.phone), false);
  -- em sombra só o piloto e o número de teste da equipe gravam (mesma regra do chatwoot-bot: noPiloto)
  if (select value->>'mode' from settings where key = 'attendance_mode') = 'sombra'
     and not v_teste and not coalesce(fn_piloto_vale(v_conv.phone), false) then
    return 'modo sombra: o bot só observa';
  end if;
  if v_conv.equipe_escreveu_em is not null and v_conv.equipe_escreveu_em > now() - interval '10 minutes' then
    return 'a equipe escreveu na conversa há menos de 10 minutos';
  end if;
  select coalesce((value #>> '{piloto,ligado}')::boolean, false) into v_ligado from settings where key = 'bot_autonomia';
  if coalesce(v_ligado, false) and not v_teste and not coalesce(fn_piloto_vale(v_conv.phone), false) then
    return 'passageiro fora do piloto';
  end if;
  return null;
end;
$$;
