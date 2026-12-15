"""Publication is independent from eligibility for automatic file collection."""
import json
from pathlib import Path
from urllib.parse import urlsplit,parse_qsl,urlencode
from . import db


def canonical(url):
    p=urlsplit(url)
    return ((p.hostname or '').lower().removeprefix('www.'),p.path,urlencode(sorted(parse_qsl(p.query,keep_blank_values=True))))


def known_image(candidate,scope):
    profiles=json.loads((Path(__file__).with_name('document_profiles.json')).read_text(encoding='utf-8'))
    for profile in profiles:
        if canonical(profile['file_url'])==canonical(candidate['url']) and all(profile[k]==scope[k] for k in ('fiscal_year','budget_type','revision_no','approval_status')):
            return profile
    return None


def classify_pdf(path):
    import fitz,re
    with fitz.open(path) as doc:
        count=len(doc)
        if not count:return dict(image=False,pages=0,sampled=0,image_samples=0,text_samples=0)
        # Body samples exclude the cover on long documents and include every section range.
        indices=set(range(count)) if count<=4 else set(range(2,min(12,count)))|{2+int(i*(count-3)/19) for i in range(20)}
        image=0;text=0;used=0
        for n in sorted(indices):
            pg=doc[n];value=pg.get_text();letters=len(re.findall(r'[가-힣A-Za-z]',value));has_image=bool(pg.get_images())
            if letters>=40:text+=1
            elif has_image:image+=1
            used+=1
        return dict(image=image>=(1 if count<=4 else 3) and text==0,pages=count,sampled=used,image_samples=image,text_samples=text,method='본문 표본 페이지의 텍스트·이미지 확인')
