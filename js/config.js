// Supabase connection for accounts + sync.
// Leave both blank and the app runs exactly as before: progress saved on the phone only, no sign-in.
// Fill them in from Supabase -> Project Settings -> API (Project URL, and the "anon" / publishable key).
// The anon key is meant to be public; row-level security in supabase/schema.sql protects the data.
// NEVER put the service_role / secret key here.
window.TJ_SUPABASE = {
  url: 'https://rkrngiamjbynogzxjyge.supabase.co',
  anonKey: 'sb_publishable_z4vOY7IcSIXfma2NN4FMJg_6l_HNGqQ'
};
