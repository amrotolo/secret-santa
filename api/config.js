// Tells the page which mode to run in. Settings come from environment variables,
// so no keys live in the repository.
//
//   SUPABASE_URL + SUPABASE_ANON_KEY set  -> "live" mode (one shared exchange in your database)
//   neither set, or DEMO_MODE=1           -> "demo" mode (saved in each visitor's browser)
module.exports = (req, res) => {
  const url = process.env.SUPABASE_URL || '';
  const key = process.env.SUPABASE_ANON_KEY || '';
  const demo = process.env.DEMO_MODE === '1' || !url || !key;
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    mode: demo ? 'demo' : 'live',
    supabaseUrl: demo ? null : url,
    supabaseAnonKey: demo ? null : key   // the anon key is meant to be public
  });
};
