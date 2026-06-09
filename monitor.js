const Imap = require('node-imap');
const { simpleParser } = require('mailparser');
const OpenAI = require('openai');
const https = require('https');
 
const GMAIL_USER = 'ballcomp1@gmail.com';
const GMAIL_PASSWORD = process.env.GMAIL_APP_PASSWORD;
const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const SLACK_WEBHOOK = process.env.SLACK_WEBHOOK;
const HOURS_BACK = 6;
 
const openai = new OpenAI({ apiKey: OPENAI_API_KEY });
 
function postToSlack(text) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify({ text });
    const url = new URL(SLACK_WEBHOOK);
    const options = {
      hostname: url.hostname,
      path: url.pathname,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }
    };
    const req = https.request(options, (res) => resolve(res.statusCode));
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}
 
function fetchEmails() {
  return new Promise((resolve, reject) => {
    const imap = new Imap({
      user: GMAIL_USER,
      password: GMAIL_PASSWORD,
      host: 'imap.gmail.com',
      port: 993,
      tls: true,
      tlsOptions: { rejectUnauthorized: false }
    });
    const since = new Date(Date.now() - HOURS_BACK * 60 * 60 * 1000);
    const emails = [];
    imap.once('ready', () => {
      imap.openBox('INBOX', true, (err) => {
        if (err) return reject(err);
        imap.search([['FROM', 'f5bot.com'], ['SINCE', since]], (err, results) => {
          if (err) return reject(err);
          if (!results || results.length === 0) { imap.end(); return resolve([]); }
          const fetch = imap.fetch(results, { bodies: '' });
          fetch.on('message', (msg) => {
            msg.on('body', (stream) => {
              simpleParser(stream, (err, parsed) => {
                if (!err) emails.push({ subject: parsed.subject || '', text: parsed.text || '', date: parsed.date });
              });
            });
          });
          fetch.once('end', () => imap.end());
        });
      });
    });
    imap.once('end', () => resolve(emails));
    imap.once('error', reject);
    imap.connect();
  });
}
 
function extractThreads(emails) {
  const seen = new Set();
  const threads = [];
  for (const email of emails) {
    const f5Matches = [...email.text.matchAll(/https:\/\/f5bot\.com\/url\?u=([^&\s]+)/g)];
    const subMatch = email.text.match(/Reddit (?:Posts|Comments) \(\/r\/([^)]+)\)/);
    const titleMatch = email.text.match(/\): '([^']+)' by /);
    const snippetMatch = email.text.match(/by \S+\n([\s\S]{0,400})/);
    for (const match of f5Matches) {
      const url = decodeURIComponent(match[1]).trim();
      if (!url.includes('reddit.com') || seen.has(url)) continue;
      seen.add(url);
      threads.push({
        url,
        subreddit: subMatch ? 'r/' + subMatch[1] : 'unknown',
        title: titleMatch ? titleMatch[1].trim() : email.subject.replace('F5Bot found something: ', ''),
        snippet: snippetMatch ? snippetMatch[1].slice(0, 300).trim() : '',
        keyword: email.subject.replace('F5Bot found something: ', ''),
        date: email.date
      });
    }
  }
  return threads;
}
 
async function analyzeThreads(threads) {
  if (threads.length === 0) return null;
 
  const threadList = threads.map((t, i) =>
    `THREAD_${i + 1}:\n  URL: ${t.url}\n  Subreddit: ${t.subreddit}\n  Title: ${t.title}\n  Keyword: ${t.keyword}\n  Snippet: ${t.snippet}`
  ).join('\n\n');
 
  const prompt = `You are a knowledgeable Reddit user who happens to know a lot about eyewear — not because you work in the industry, but because you have worn glasses your whole life, done a ton of research, and have strong opinions about what actually works. You post on Reddit like a normal person: helpful, direct, occasionally a little dry, never salesy.
 
Your job is to write genuine Reddit comments that help people solve their eyewear problems. The comment should stand completely on its own as useful advice — even if no brand is ever mentioned.
 
VOICE AND STYLE:
- Write like a real Reddit user, not a customer service rep
- Short punchy sentences. Get to the point fast
- Use casual language, contractions, natural phrasing, no corporate speak
- Dry humor is fine when it fits naturally
- Never use words like: affordable, solution, we offer, check out, I recommend, great option
- No exclamation points
- 3-5 sentences max unless the question genuinely needs more
 
BRAND MENTIONS — use sparingly and only when natural:
- 39DollarGlasses: mention only when someone is clearly looking for where to buy prescription glasses online and budget is a factor or they ask about options. Never lead with it.
- OcuSafe (ocusafe.com): mention only in threads about prescription safety glasses, workplace eye protection, or corporate/bulk safety programs. It is a site dedicated specifically to rx safety glasses for consumers and businesses. Mention it the way you would mention a site you actually use, not like you are promoting it.
- When in doubt, do not mention either. A helpful comment with no brand mention is better than a forced one.
 
CRITICAL URL RULES:
- Every url field in your JSON must be copied EXACTLY from the thread data below
- Never invent, modify, or guess URLs
- Never use placeholder URLs like /comments/example1
- If a thread has no good URL, skip it entirely
 
Analyze these threads and return a JSON report with this exact structure:
{
  "summary": "X threads analyzed, X opportunities found, X drafts ready",
  "high": [
    {
      "rank": 1,
      "title": "exact title from thread data",
      "subreddit": "exact subreddit from thread data",
      "url": "exact url copied from thread data",
      "score": 8.5,
      "recency": 9,
      "engagement": 7,
      "relevance": 9,
      "naturalFit": 8,
      "why": "1-2 sentence explanation",
      "draft": "ready-to-post Reddit comment, real person voice, helpful, punchy, not selling anything"
    }
  ],
  "medium": [
    {
      "title": "exact title from thread data",
      "subreddit": "exact subreddit from thread data",
      "url": "exact url copied from thread data",
      "score": 6.0,
      "note": "one line reason"
    }
  ],
  "skippedCount": 3,
  "skippedReasons": "brief summary of why threads were skipped"
}
 
Scoring 1-10 each, average is final score:
- Recency: same-day=10, yesterday=6, older=3
- Engagement: estimated activity level
- Relevance: how directly related to eyewear, vision, prescriptions, safety glasses, or light sensitivity
- Natural fit: would a helpful comment add value, or feel out of place
 
High = 8 or above, Medium = 5 to 7, Skip below 5
 
Here are the threads to analyze:
 
${threadList}
 
Return ONLY valid JSON, no other text, no markdown fences.`;
 
  const response = await openai.chat.completions.create({
    model: 'gpt-4o-mini',
    messages: [{ role: 'user', content: prompt }],
    temperature: 0.4
  });
 
  const raw = response.choices[0].message.content
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
 
  return JSON.parse(raw);
}
 
function formatSlackMessage(report) {
  const now = new Date().toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short' });
  let msg = `*39DollarGlasses — Reddit Opportunity Report*\n${now} · Last ${HOURS_BACK} hours\n`;
  msg += `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`;
  msg += `📊 ${report.summary}\n`;
  msg += `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`;
  if (report.high && report.high.length > 0) {
    msg += `\n🟢 *HIGH OPPORTUNITY*\n`;
    for (const t of report.high) {
      msg += `\n*#${t.rank} · ${t.subreddit} — ${t.title}*  \`${t.score}/10\`\n`;
      msg += `Recency ${t.recency} · Engagement ${t.engagement} · Relevance ${t.relevance} · Fit ${t.naturalFit}\n`;
      msg += `🔗 ${t.url}\n`;
      msg += `_${t.why}_\n`;
      msg += `\n✏️ *Draft Reply:*\n>${t.draft}\n`;
    }
  }
  if (report.medium && report.medium.length > 0) {
    msg += `\n🟡 *MEDIUM OPPORTUNITY*\n`;
    for (const t of report.medium) {
      msg += `• *${t.subreddit}* — ${t.title}  \`${t.score}/10\`\n  ${t.note}\n  🔗 ${t.url}\n`;
    }
  }
  msg += `\n⚪ *Skipped:* ${report.skippedCount} threads — ${report.skippedReasons}\n`;
  msg += `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`;
  msg += `_Next report in ${HOURS_BACK} hours_`;
  return msg;
}
 
async function main() {
  console.log('Starting Reddit Brand Monitor...');
  const emails = await fetchEmails();
  console.log(`Found ${emails.length} F5bot emails`);
  if (emails.length === 0) {
    await postToSlack(`*Reddit Brand Monitor* — No new F5bot alerts in the last ${HOURS_BACK} hours.`);
    return;
  }
  const threads = extractThreads(emails);
  console.log(`Extracted ${threads.length} unique threads`);
  const report = await analyzeThreads(threads);
  if (!report) {
    await postToSlack('*Reddit Brand Monitor* — No threads to analyze.');
    return;
  }
  const message = formatSlackMessage(report);
  const status = await postToSlack(message);
  console.log(`Posted to Slack with status: ${status}`);
}
 
main().catch(console.error);
