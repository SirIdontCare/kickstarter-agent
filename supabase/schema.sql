-- ============================================================
-- AGENT Z KURSU, WERSJA KOMPLETNA: baza danych (wspólna dla wersji web i Python)
--
-- Jak uruchomić: Supabase -> SQL Editor -> wklej cały plik -> Run.
-- Skrypt można uruchamiać wiele razy: tworzy tylko to, czego brakuje,
-- a reguły bezpieczeństwa (RLS) ustawia od nowa.
--
-- Nazwy tabel nie powtarzają tabel z lekcji kursu (conversations, messages,
-- api_usage), więc w razie potrzeby możesz użyć projektu Supabase z kursu.
-- Lepiej jednak założyć nowy projekt: to ma być baza Twojej aplikacji.
--
-- Zasada dla każdej tabeli z danymi użytkownika:
--   kolumna user_id (wypełnia ją baza: auth.uid()), włączony RLS,
--   polityka "tylko własne wiersze" i grant dla roli authenticated.
-- ============================================================


-- ---------- Rozmowy ----------
-- Jedna rozmowa = jeden wiersz. Pole messages trzyma całą rozmowę
-- w formacie wiadomości AI SDK (UIMessage[]), razem z użyciem narzędzi.
-- Identyfikator (uuid) tworzy przeglądarka przy pierwszej wiadomości.

create table if not exists public.chats (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title text not null default 'Nowa rozmowa',
  messages jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists chats_user_updated_idx on public.chats (user_id, updated_at desc);

alter table public.chats enable row level security;

drop policy if exists "chats: tylko własne wiersze" on public.chats;
create policy "chats: tylko własne wiersze" on public.chats
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

grant select, insert, update, delete on public.chats to authenticated;


-- ---------- Notatki (PRZYKŁAD do podmiany) ----------
-- Przykładowa "rzecz", którą agent czyta i zapisuje narzędziami.
-- W swojej aplikacji zamień ją na własną: zamówienia, rezerwacje, zadania, klientów...

create table if not exists public.notes (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  content text not null check (char_length(content) between 1 and 2000),
  created_at timestamptz not null default now()
);

create index if not exists notes_user_created_idx on public.notes (user_id, created_at desc);

alter table public.notes enable row level security;

drop policy if exists "notes: tylko własne wiersze" on public.notes;
create policy "notes: tylko własne wiersze" on public.notes
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

grant select, insert, update, delete on public.notes to authenticated;


-- ---------- Rejestr użycia (bezpieczniki kosztów) ----------
-- Jeden wiersz po każdym wywołaniu modelu (odpowiedź czatu, misja, triage, briefing...): ile tokenów zużyło.
-- Z tej tabeli liczymy limit wiadomości na godzinę i limit tokenów na dzień.
-- Zalogowana osoba może tylko czytać i dopisywać swoje wiersze.
-- Celowo NIE ma uprawnień update i delete: nikt nie wyzeruje sobie licznika.

create table if not exists public.usage_log (
  id bigint generated always as identity primary key,
  -- puste user_id = wywołanie bez zalogowanej osoby (cron, webhook)
  user_id uuid default auth.uid() references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  kind text not null default 'chat'
    check (kind in ('chat', 'summary', 'mission', 'triage', 'briefing', 'webhook', 'embedding', 'image')),
  model text,
  input_tokens integer not null default 0 check (input_tokens >= 0),
  output_tokens integer not null default 0 check (output_tokens >= 0)
);

create index if not exists usage_log_user_created_idx on public.usage_log (user_id, created_at desc);

alter table public.usage_log enable row level security;

drop policy if exists "usage_log: czytanie własnych" on public.usage_log;
create policy "usage_log: czytanie własnych" on public.usage_log
  for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "usage_log: dopisywanie własnych" on public.usage_log;
create policy "usage_log: dopisywanie własnych" on public.usage_log
  for insert to authenticated
  with check (user_id = (select auth.uid()));

revoke update, delete on public.usage_log from authenticated;
grant select, insert on public.usage_log to authenticated;

-- Stan limitów zalogowanej osoby jednym zapytaniem:
-- ile wywołań modelu (odpowiedzi, misji, podsumowań, obrazów; bez embeddingów) od hour_start, ile tokenów
-- od day_start i kiedy było najstarsze wywołanie z ostatniej godziny
-- (od niego liczymy, kiedy limit puści).
-- security invoker = funkcja działa z prawami osoby, więc RLS nadal obowiązuje.
create or replace function public.usage_status(hour_start timestamptz, day_start timestamptz)
returns table (messages_last_hour bigint, tokens_today bigint, oldest_in_hour timestamptz)
language sql
stable
security invoker
set search_path = ''
as $$
  -- Limit godzinowy liczy wiadomości, misje, podsumowania i obrazy. Embeddingi (wyszukiwanie w bazie
  -- wiedzy, triage, dodawanie dokumentów) to części tych zadań: liczą się tylko do tokenów dziennych.
  select
    count(*) filter (where u.created_at >= hour_start and u.kind <> 'embedding'),
    coalesce(sum(u.input_tokens::bigint + u.output_tokens::bigint) filter (where u.created_at >= day_start), 0)::bigint,
    min(u.created_at) filter (where u.created_at >= hour_start and u.kind <> 'embedding')
  from public.usage_log u
  where u.user_id = (select auth.uid())
    and u.created_at >= least(hour_start, day_start);
$$;

revoke execute on function public.usage_status(timestamptz, timestamptz) from public, anon;
grant execute on function public.usage_status(timestamptz, timestamptz) to authenticated;


-- ============================================================
-- CZĘŚĆ 2: funkcje z lekcji 5-11
-- ============================================================

-- ---------- Profil użytkownika (lekcja 5) ----------
-- To, co agent pamięta o osobie: imię i preferencje. Jeden wiersz na osobę.
-- Agent dopisuje fakty narzędziem zapisz_profil (po zatwierdzeniu); serwer dołącza profil
-- do instrukcji przy każdym kroku agenta, więc profil ma ograniczony rozmiar także tutaj:
-- osoba może zmienić swój wiersz z pominięciem aplikacji (to jej dane), ale nie rozdmucha go.

create table if not exists public.profiles (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  name text check (name is null or char_length(name) <= 100),
  preferences jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.profiles drop constraint if exists profiles_preferences_size;
alter table public.profiles add constraint profiles_preferences_size
  check (jsonb_typeof(preferences) = 'object' and pg_column_size(preferences) <= 8192);

alter table public.profiles enable row level security;

drop policy if exists "profiles: tylko własny wiersz" on public.profiles;
create policy "profiles: tylko własny wiersz" on public.profiles
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

grant select, insert, update, delete on public.profiles to authenticated;


-- ---------- Baza wiedzy (lekcja 6) ----------
-- Dokumenty firmy/aplikacji, wspólne dla wszystkich zalogowanych osób.
-- Dokument jest publiczny (cennik, regulamin, FAQ: czyta i wyszukuje każdy zalogowany) albo
-- wewnętrzny (publiczny = false): widzi go tylko administrator, przez serwer kluczem secret.
-- Rejestracja jest otwarta, więc wewnętrzne dokumenty nie mogą być widoczne dla zwykłych kont.
-- Dodaje i usuwa tylko administrator: serwer sprawdza ADMIN_EMAILS i zapisuje kluczem secret
-- (brak polityk zapisu dla użytkowników).
-- Embedding: 1536 liczb (model openai/text-embedding-3-small). Przy innym modelu zmień
-- 1536 w tabeli kb_chunks i w funkcji kb_match.

create extension if not exists vector with schema extensions;

create table if not exists public.kb_documents (
  id bigint generated always as identity primary key,
  title text not null check (char_length(title) between 1 and 200),
  chunk_count integer not null default 0,
  publiczny boolean not null default true,
  created_at timestamptz not null default now()
);

-- Baza z wcześniejszej wersji: dokłada kolumnę (dotychczasowe dokumenty zostają publiczne).
alter table public.kb_documents add column if not exists publiczny boolean not null default true;

create table if not exists public.kb_chunks (
  id bigint generated always as identity primary key,
  document_id bigint not null references public.kb_documents (id) on delete cascade,
  chunk_index integer not null,
  content text not null,
  embedding extensions.vector(1536) not null
);

create index if not exists kb_chunks_document_idx on public.kb_chunks (document_id);
create index if not exists kb_chunks_embedding_idx on public.kb_chunks
  using hnsw (embedding extensions.vector_cosine_ops);

alter table public.kb_documents enable row level security;
alter table public.kb_chunks enable row level security;

-- Stare polityki („czytają zalogowani”, using (true)) usuwamy: dawały każdemu wszystkie dokumenty.
drop policy if exists "kb_documents: czytają zalogowani" on public.kb_documents;
drop policy if exists "kb_documents: publiczne czytają zalogowani" on public.kb_documents;
create policy "kb_documents: publiczne czytają zalogowani" on public.kb_documents
  for select to authenticated using (publiczny);

drop policy if exists "kb_chunks: czytają zalogowani" on public.kb_chunks;
drop policy if exists "kb_chunks: z publicznych dokumentów" on public.kb_chunks;
create policy "kb_chunks: z publicznych dokumentów" on public.kb_chunks
  for select to authenticated
  using (exists (select 1 from public.kb_documents d where d.id = document_id and d.publiczny));

revoke insert, update, delete on public.kb_documents, public.kb_chunks from anon, authenticated;
grant select on public.kb_documents, public.kb_chunks to authenticated;

-- Najbliższe znaczeniem fragmenty dla pytania (embedding pytania tym samym modelem).
-- security invoker: zalogowana osoba dostaje tylko fragmenty publicznych dokumentów (RLS wyżej),
-- administrator przez serwer kluczem secret także wewnętrzne.
create or replace function public.kb_match(query_embedding extensions.vector(1536), match_count integer default 3)
returns table (id bigint, document_id bigint, title text, content text, similarity double precision)
language sql
stable
security invoker
set search_path = public, extensions
as $$
  select c.id, c.document_id, d.title, c.content, 1 - (c.embedding <=> query_embedding) as similarity
  from public.kb_chunks c
  join public.kb_documents d on d.id = c.document_id
  order by c.embedding <=> query_embedding
  limit least(greatest(match_count, 1), 10);
$$;

revoke execute on function public.kb_match(extensions.vector, integer) from public, anon;
grant execute on function public.kb_match(extensions.vector, integer) to authenticated;


-- ---------- Briefingi i reakcje na zdarzenia (lekcja 9) ----------
-- Zapisuje i czyta tylko serwer (cron, webhook, panel administratora) kluczem secret:
-- RLS włączony bez żadnych polityk dla użytkowników.
-- Ochronę przed dublami robi sama baza (dwa wywołania w tej samej chwili dają jeden wiersz):
--   - jeden briefing z crona na dzień (run_date = data w Polsce),
--   - jedno zdarzenie webhooka na event_id.

create table if not exists public.agent_briefings (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  run_date date not null,
  trigger text not null check (trigger in ('reczny', 'cron', 'webhook')),
  status text not null check (status in ('ok', 'czesciowy', 'blad')),
  content text not null,
  sources jsonb not null default '{}'::jsonb,
  event_id text,
  event_type text
);

create unique index if not exists agent_briefings_one_cron_per_day
  on public.agent_briefings (run_date) where trigger = 'cron';
create unique index if not exists agent_briefings_event_once
  on public.agent_briefings (event_id) where event_id is not null;
create index if not exists agent_briefings_created_idx on public.agent_briefings (created_at desc);

alter table public.agent_briefings enable row level security;
revoke all on public.agent_briefings from anon, authenticated;


-- ---------- Dziennik bezpieczeństwa (lekcja 10) ----------
-- Każda blokada: odrzucone wejście, zatrzymana odpowiedź, limit godzinowy, limit dzienny.
-- Bez treści rozmów, tylko krótki powód. Osoba może dopisać zdarzenie o sobie,
-- ale nie może go czytać ani usuwać; całość widzi administrator (klucz secret).

create table if not exists public.security_log (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  user_id uuid default auth.uid() references auth.users (id) on delete set null,
  kind text not null check (kind in ('odrzucone_wejscie', 'zatrzymana_odpowiedz', 'limit_godzinowy', 'limit_dzienny')),
  reason text not null check (char_length(reason) <= 300)
);

create index if not exists security_log_created_idx on public.security_log (created_at desc);

alter table public.security_log enable row level security;

drop policy if exists "security_log: dopisywanie o sobie" on public.security_log;
create policy "security_log: dopisywanie o sobie" on public.security_log
  for insert to authenticated
  with check (user_id = (select auth.uid()));

revoke all on public.security_log from anon, authenticated;
grant insert on public.security_log to authenticated;


-- ---------- Plany (moduł płatności Stripe, opcjonalny: docs/PLATNOSCI.md) ----------
-- Jeden wiersz na osobę: stan jej subskrypcji w Stripe. Zapisuje go WYŁĄCZNIE serwer kluczem secret,
-- po zdarzeniu podpisanym przez Stripe (POST /api/billing/webhook). Osoba może tylko czytać swój wiersz:
-- nie ma insert ani update, więc nikt nie wpisze sobie planu sam.
-- Bez włączonego modułu tabela stoi pusta i niczego nie zmienia.

create table if not exists public.subscriptions (
  user_id uuid primary key references auth.users (id) on delete cascade,
  stripe_customer_id text not null,
  stripe_subscription_id text not null,
  status text not null,
  price_id text,
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  updated_at timestamptz not null default now()
);

alter table public.subscriptions enable row level security;

drop policy if exists "subscriptions: czytanie własnego" on public.subscriptions;
create policy "subscriptions: czytanie własnego" on public.subscriptions
  for select to authenticated
  using (user_id = (select auth.uid()));

revoke all on public.subscriptions from anon, authenticated;
grant select on public.subscriptions to authenticated;


-- ---------- Zestawienia dla administratora (lekcje 10-11) ----------
-- Wywołuje je tylko serwer kluczem secret, po sprawdzeniu ADMIN_EMAILS.

-- Ostatnie zdarzenia bezpieczeństwa z adresem e-mail osoby.
create or replace function public.admin_security_events(limit_count integer default 50)
returns table (id bigint, created_at timestamptz, email text, kind text, reason text)
language sql
stable
security invoker
set search_path = ''
as $$
  select s.id, s.created_at, u.email::text, s.kind, s.reason
  from public.security_log s
  left join auth.users u on u.id = s.user_id
  order by s.created_at desc
  limit least(greatest(limit_count, 1), 200);
$$;

-- Zużycie od day_start według osób: tokeny, wywołania i blokady limitów.
create or replace function public.admin_usage_by_user(day_start timestamptz)
returns table (user_id uuid, email text, calls bigint, input_tokens bigint, output_tokens bigint, limit_hits bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  with usage as (
    select l.user_id, count(*) as calls,
           sum(l.input_tokens::bigint) as input_tokens, sum(l.output_tokens::bigint) as output_tokens
    from public.usage_log l
    where l.created_at >= day_start
    group by l.user_id
  ), hits as (
    select s.user_id, count(*) as limit_hits
    from public.security_log s
    where s.created_at >= day_start and s.kind in ('limit_godzinowy', 'limit_dzienny')
    group by s.user_id
  )
  select coalesce(us.user_id, h.user_id), u.email::text,
         coalesce(us.calls, 0)::bigint, coalesce(us.input_tokens, 0)::bigint,
         coalesce(us.output_tokens, 0)::bigint, coalesce(h.limit_hits, 0)::bigint
  from usage us
  full join hits h on h.user_id = us.user_id
  left join auth.users u on u.id = coalesce(us.user_id, h.user_id)
  order by coalesce(us.input_tokens, 0) + coalesce(us.output_tokens, 0) desc;
$$;

-- Dane do wykresów: każdy dzień od since (data w Polsce), także dni bez danych (zera).
-- Jeden wiersz = dzień + model (koszt liczy aplikacja z cennika modeli).
create or replace function public.admin_daily_stats(since date)
returns table (day date, model text, calls bigint, input_tokens bigint, output_tokens bigint,
               active_users bigint, new_chats bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  with days as (
    select d::date as day
    from generate_series(since::timestamp, (now() at time zone 'Europe/Warsaw')::date::timestamp, interval '1 day') d
  ), usage as (
    select (l.created_at at time zone 'Europe/Warsaw')::date as day, coalesce(l.model, 'nieznany') as model,
           count(*) as calls, sum(l.input_tokens::bigint) as input_tokens, sum(l.output_tokens::bigint) as output_tokens
    from public.usage_log l
    where l.created_at >= (since::timestamp at time zone 'Europe/Warsaw')
    group by 1, 2
  ), active as (
    select (l.created_at at time zone 'Europe/Warsaw')::date as day, count(distinct l.user_id) as active_users
    from public.usage_log l
    where l.created_at >= (since::timestamp at time zone 'Europe/Warsaw')
    group by 1
  ), new_chats as (
    select (c.created_at at time zone 'Europe/Warsaw')::date as day, count(*) as new_chats
    from public.chats c
    where c.created_at >= (since::timestamp at time zone 'Europe/Warsaw')
    group by 1
  )
  select d.day, u.model, coalesce(u.calls, 0)::bigint, coalesce(u.input_tokens, 0)::bigint,
         coalesce(u.output_tokens, 0)::bigint, coalesce(a.active_users, 0)::bigint, coalesce(nc.new_chats, 0)::bigint
  from days d
  left join usage u on u.day = d.day
  left join active a on a.day = d.day
  left join new_chats nc on nc.day = d.day
  order by d.day, u.model;
$$;

revoke execute on function public.admin_security_events(integer) from public, anon, authenticated;
revoke execute on function public.admin_usage_by_user(timestamptz) from public, anon, authenticated;
revoke execute on function public.admin_daily_stats(date) from public, anon, authenticated;
grant execute on function public.admin_security_events(integer) to service_role;
grant execute on function public.admin_usage_by_user(timestamptz) to service_role;
grant execute on function public.admin_daily_stats(date) to service_role;
