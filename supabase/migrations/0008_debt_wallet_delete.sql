alter table public.transactions add column if not exists debt_id uuid references public.debts(id);
create index if not exists transactions_debt_id_idx on public.transactions(debt_id) where debt_id is not null;

create or replace function public.create_debt_with_wallet(
 dir text, party text, principal_amount numeric, due date, memo text, wallet uuid, category uuid, tx_date date
) returns uuid language plpgsql security invoker set search_path=public as $$
declare fid uuid; did uuid; typ text;
begin
 if dir not in ('payable','receivable') or principal_amount is null or principal_amount<=0 or nullif(trim(party),'') is null or tx_date is null then raise exception 'Data utang/piutang tidak valid'; end if;
 select w.family_id into fid from wallets w where w.id=wallet and w.is_active and w.deleted_at is null;
 if fid is null or not has_family_role(fid,array['owner','admin','member']) then raise exception 'Dompet tidak tersedia atau akses ditolak'; end if;
 typ:=case when dir='payable' then 'income' else 'expense' end;
 if not exists(select 1 from categories c where c.id=category and c.family_id=fid and c.type=typ and c.is_active and c.deleted_at is null) then raise exception 'Kategori tidak sesuai dengan jenis transaksi'; end if;
 insert into debts(family_id,direction,counterparty,principal,due_date,notes,created_by) values(fid,dir,trim(party),principal_amount,due,nullif(trim(memo),''),auth.uid()) returning id into did;
 insert into transactions(family_id,type,date,amount,wallet_id,category_id,description,debt_id,created_by) values(fid,typ,tx_date,principal_amount,wallet,category,(case when dir='payable' then 'Penerimaan utang: ' else 'Pemberian piutang: ' end)||trim(party),did,auth.uid());
 return did;
end $$;

create or replace function public.delete_debt_with_transactions(did uuid) returns void language plpgsql security invoker set search_path=public as $$
declare dd debts; stamp timestamptz:=now();
begin
 select * into dd from debts where id=did and deleted_at is null for update;
 if not found then raise exception 'Utang/piutang tidak ditemukan'; end if;
 if not has_family_role(dd.family_id,array['owner','admin','member']) then raise exception 'Akses ditolak'; end if;
 update transactions set deleted_at=stamp,updated_by=auth.uid() where family_id=dd.family_id and deleted_at is null and (debt_id=did or debt_payment_id in(select id from debt_payments where debt_id=did and family_id=dd.family_id));
 update debt_payments set deleted_at=stamp,updated_by=auth.uid() where debt_id=did and family_id=dd.family_id and deleted_at is null;
 update debts set deleted_at=stamp,updated_by=auth.uid() where id=did and family_id=dd.family_id and deleted_at is null;
end $$;
revoke all on function public.create_debt_with_wallet(text,text,numeric,date,text,uuid,uuid,date) from public;
revoke all on function public.delete_debt_with_transactions(uuid) from public;
grant execute on function public.create_debt_with_wallet(text,text,numeric,date,text,uuid,uuid,date) to authenticated;
grant execute on function public.delete_debt_with_transactions(uuid) to authenticated;
