// Fill in the values from your Supabase project and your VAPID keys.
// All three are safe to make public (they are browser-side keys).
// Never put the service_role key here.
window.APP_CONFIG = {
  supabaseUrl: 'https://qkfmtwwcpsdprbuvapsh.supabase.co',      // e.g. 'https://abcdefgh.supabase.co'
  supabaseAnonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFrZm10d3djcHNkcHJidXZhcHNoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYwODM1OTksImV4cCI6MjExMTY1OTU5OX0.wTgbBaa3ftCH8mg-a14BS4cj-t0J4Js3U7M4RH3cDuA',  // the "anon public" / "publishable" key
  vapidPublicKey: 'BKjn-1iCNKS0zivm2bd-Ufv9ibz7Eb4HM7Agmdrb0TcvCYdrlvN8a6JfJHML_nvazNbEd8fxYIcDxsD7W30ca9c',   // public key from npm run vapid-keys
};
