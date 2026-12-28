# Free probe (no AI, no paid service): how many freely licensed VIDEOS exist
# for places that got no card for lack of photos? Sources: Wikimedia Commons
# (video files) and the Internet Archive (movies with a CC or public domain
# licence). Counts only; nothing is downloaded or published.
import json,sys,time,re,unicodedata,urllib.request,urllib.parse
UA={'User-Agent':'ROUTE-Editorial-ImageScout/0.1 (https://github.com/leontattooart)'}
FREE=re.compile(r'creativecommons\.org/(licenses/(by|by-sa)/|publicdomain/)',re.I)
def norm(s):return re.sub(r'[^a-z0-9 ]',' ',unicodedata.normalize('NFD',s.replace('đ','d').replace('Đ','D')).encode('ascii','ignore').decode().lower())
def get(url,tries=4):
  for i in range(tries):
    try:return json.load(urllib.request.urlopen(urllib.request.Request(url,headers=UA),timeout=30))
    except Exception as e:
      if i==tries-1:raise
      time.sleep(5*(i+1))
def keys(name):return [t for t in norm(name.split('(')[0]).split() if len(t)>2]
places=json.load(open(sys.argv[1]));res=[]
for p in places:
  q=p['name'].split('(')[0].strip();k=keys(q);row={'name':p['name'],'area':p['area'],'commons':[],'archive':[]}
  try:
    d=get('https://commons.wikimedia.org/w/api.php?'+urllib.parse.urlencode({'action':'query','list':'search','srnamespace':6,'srlimit':20,'format':'json','srsearch':f'{q} filemime:video'}))
    row['commons']=[x['title'] for x in d.get('query',{}).get('search',[]) if k and all(t in norm(x['title']) for t in k)]
  except Exception as e:row['commons_error']=str(e)[:80]
  try:
    d=get('https://archive.org/advancedsearch.php?'+urllib.parse.urlencode({'q':f'({q}) AND mediatype:movies','fl[]':['identifier','title','licenseurl'],'rows':50,'output':'json'},doseq=True))
    row['archive']=[x['identifier']+' | '+str(x.get('title',''))[:80] for x in d['response']['docs'] if FREE.search(str(x.get('licenseurl',''))) and k and all(t in norm(str(x.get('title',''))) for t in k)]
  except Exception as e:row['archive_error']=str(e)[:80]
  res.append(row);time.sleep(1.5)
hit=[r for r in res if r['commons'] or r['archive']]
print(f'Places: {len(res)}; with a free video: {len(hit)} (Commons {sum(1 for r in res if r["commons"])}, Internet Archive {sum(1 for r in res if r["archive"])}); errors {sum(1 for r in res if "commons_error" in r or "archive_error" in r)}')
for r in hit:print('-',r['name'],'| Commons:',r['commons'][:3],'| Archive:',r['archive'][:3])
json.dump(res,open('video-probe-result.json','w'),ensure_ascii=False,indent=1)
