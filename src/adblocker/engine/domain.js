const UNSAFE_BROAD_DOMAINS = new Set([
  'co.uk','org.uk','ac.uk','gov.uk','com.au','net.au','org.au','edu.au','gov.au',
  'co.nz','org.nz','govt.nz','co.jp','ne.jp','or.jp','co.in','firm.in','net.in',
  'org.in','gen.in','ind.in','gov.in','ac.in','com.br','com.cn','com.sg','com.hk',
  'com.mx','com.tr','com.tw','com.ar','com.pl','com.ua','com.ru','co.za','com.ng',
  'com.my','com.ph','com.pk','co.kr','co.id','co.il','github.io','blogspot.com',
  'wordpress.com','cloudfront.net','azurewebsites.net','appspot.com','herokuapp.com',
  'vercel.app','netlify.app','workers.dev','pages.dev','firebaseapp.com','web.app',
  's3.amazonaws.com','amazonaws.com','storage.googleapis.com','googleusercontent.com',
  'githubusercontent.com'
]);
const RESERVED_SUFFIXES = [
  '.localhost','.local','.internal','.lan','.test','.example','.invalid',
  '.private','.corp','.intranet','.home.arpa'
];

export function canonicalFilterDomain(input) {
  if (typeof input !== 'string' || !input || input.length > 253) return null;
  const candidate = input.toLowerCase().replace(/\.$/, '');
  if (!candidate || candidate.startsWith('.') || candidate.endsWith('.') || candidate.includes('..')) return null;
  if (candidate === 'localhost' || candidate === 'home.arpa' || candidate.endsWith('.onion')
    || RESERVED_SUFFIXES.some((suffix) => candidate.endsWith(suffix))
    || UNSAFE_BROAD_DOMAINS.has(candidate)) return null;
  try {
    const hostname = new URL('http://' + candidate).hostname;
    if (hostname !== candidate || hostname.length > 253 || !hostname.includes('.')) return null;
    if (/^\d+(?:\.\d+){3}$/.test(hostname) || hostname.includes(':')) return null;
    const labels = hostname.split('.');
    if (labels.some((label) => !label || label.length > 63
      || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))) return null;
    return hostname;
  } catch {
    return null;
  }
}
