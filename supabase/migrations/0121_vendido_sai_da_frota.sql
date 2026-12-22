-- 0121 — CAMINHÃO DE FROTA VENDIDO: trocar o proprietário tira o caminhão da empresa (22/12)
--
-- Raphael: "um caminhão que pertencia a essa empresa (com contrato) foi vendido para
-- outra pessoa. Mesmo clicando em Abrir ficha, não tem a opção de alterar o dono."
--
-- O lápis "Trocar proprietário (o caminhão foi vendido)" só trocava o NOME: num
-- caminhão de frota isso renomearia o lead e o deixaria dentro da empresa — errado,
-- porque a relação (contrato, telefone, relação mensal) é da empresa, não da placa.
--
-- Regra: trocar o proprietário de um caminhão que está numa empresa é dizer que ele
-- foi vendido. Ele SAI da frota (`empresa_id = null`) e vira autônomo com o nome e o
-- telefone do dono novo. O que é do caminhão fica: placa, chassi, RENAVAM, data e
-- posto da última aferição (o certificado é do tacógrafo). O que é da pessoa cai:
-- autorização de mensagem, telefone confirmado, "não é mais o dono". Se não houver
-- telefone do dono novo, o caminhão fica SEM telefone (cai no balde certo) — manter o
-- telefone da empresa seria ligar para quem já vendeu. Tudo fica no histórico
-- (ligação 'atualizacao') com o nome da empresa de onde saiu.
-- Caminhão autônomo: como antes (nome; telefone se informado).

create or replace function public.atualizar_proprietario(p_lead uuid, p_nome text, p_telefone text default null)
returns jsonb
language plpgsql security definer
set search_path to 'public', 'pg_temp'
as $function$
declare v_unidade uuid; v_antigo text; v_novo text; v_fone text; v_emp uuid; v_emp_nome text;
begin
  if not public.is_equipe_ativa() then raise exception 'acesso negado'; end if;
  v_novo := nullif(btrim(coalesce(p_nome,'')),'');
  if v_novo is null then raise exception 'informe o nome do proprietario'; end if;
  v_fone := nullif(btrim(coalesce(p_telefone,'')),'');

  select c.unidade_id, c.nome, c.empresa_id, e.nome
    into v_unidade, v_antigo, v_emp, v_emp_nome
    from public.caminhoneiros c
    left join public.empresas e on e.id = c.empresa_id
   where c.id = p_lead;
  if v_unidade is null then raise exception 'lead nao encontrado'; end if;
  if not (public.is_admin() or v_unidade = public.unidade_do_usuario()) then
    raise exception 'acesso negado';
  end if;

  if v_emp is not null then
    -- 0121 — vendido: sai da frota e vira autônomo
    update public.caminhoneiros
       set nome = v_novo,
           telefone = coalesce(v_fone, ''),   -- a coluna não aceita nulo; vazio = sem telefone
           empresa_id = null,
           autorizou_whatsapp = false, autorizado_em = null, autorizado_por = null,
           telefone_confirmado_em = null,
           dono_trocou_em = null, dono_trocou_por = null,
           updated_at = now()
     where id = p_lead;

    insert into public.ligacoes (caminhoneiro_id, unidade_id, operador_id, canal, resultado, notas)
    values (p_lead, v_unidade, auth.uid(), 'sistema', 'atualizacao',
            'Vendido: saiu da frota "' || coalesce(v_emp_nome,'—') || '". Proprietário agora: "' || v_novo || '"'
            || case when v_fone is null then ' (sem telefone do dono novo)' else '' end);
  else
    update public.caminhoneiros
       set nome = v_novo,
           telefone = coalesce(v_fone, telefone),
           autorizou_whatsapp = false, autorizado_em = null, autorizado_por = null,
           dono_trocou_em = null, dono_trocou_por = null,
           updated_at = now()
     where id = p_lead;

    insert into public.ligacoes (caminhoneiro_id, unidade_id, operador_id, canal, resultado, notas)
    values (p_lead, v_unidade, auth.uid(), 'sistema', 'atualizacao',
            'Proprietário alterado de "' || coalesce(v_antigo,'—') || '" para "' || v_novo || '"');
  end if;

  return (select (to_jsonb(c) - 'documento') from public.caminhoneiros c where c.id = p_lead);
end $function$;

revoke all on function public.atualizar_proprietario(uuid, text, text) from public, anon;
grant execute on function public.atualizar_proprietario(uuid, text, text) to authenticated, service_role;
