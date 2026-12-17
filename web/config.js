// Настройки синхронизации. Оставь поля пустыми, чтобы сайт работал только локально.
//
// supabaseUrl      — Project URL из Supabase (Project Settings → API / Data API), вида https://xxxx.supabase.co
// supabaseAnonKey  — публичный ключ: "anon public" или "Publishable key" (sb_publishable_...).
//
// Этот ключ ПУБЛИЧНЫЙ по замыслу Supabase: доступ к данным защищают политики RLS
// из supabase/schema.sql (каждый видит только свои строки).
// НИКОГДА не вставляй сюда service_role / secret key.
window.HABIT_CONFIG = {
  supabaseUrl: "https://thzmfpxuelfgjkemlirh.supabase.co",
  supabaseAnonKey: "sb_publishable_T-Tcd9s99ccKH2I64AiK7A_TnTjE757",
};
