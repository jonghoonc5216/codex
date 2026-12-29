"""Generate the bundled quantity catalogs from the verified public source files."""

import argparse
import hashlib
import json
from pathlib import Path
from shutil import copyfile

import pdfplumber

from quantity_catalog import disaster_catalog, resource


def labor(name, quantity, amount, *, appendix=None):
    return resource(appendix or name,name,"인·일",amount,quantity)


def entry(code,title,pages,quantities,rows,guidance,notes):
    return {"code":code,"title":title,"chapter":int(code.split("-")[0]),"toc":pages[0],
            "pages":pages,"rows":[],"quantities":quantities,"resources":rows,"guidance":guidance,"notes":notes}


def field(key,label,**options):
    return {"key":key,"label":label,**options}


def drill(entries,code,title,pages,values,materials,grade_labels):
    for index, layer in enumerate(grade_labels):
        for spec, column in (("BX",index*2),("NX",index*2+1)):
            name = f"{title} · {layer} {spec}"
            names = ("중급기술자","보링공","특별인부","보통인부")
            rows = [labor(rate,"length",amounts[column],appendix="천공 노무") for rate,amounts in zip(names,values,strict=True)]
            rows.extend(resource("천공 재료",rate,"개",amounts[index],"length") for rate,amounts in materials if amounts[index])
            entries.append(entry(code,name,pages,[field("length","지층별 천공 연장 (m)")],rows,
                                 "시추 길이 × 공경·지층별 원단위",
                                 ["장비 손료·유류·운반·급수 등 품셈에서 별도 계상한 비용은 발주처 기준을 확인합니다."]))


def ground_entries():
    entries = [
        entry("8-1-1","보링 기계기구 설치",[1],[field("sites","설치 개소")],
              [labor(rate,"sites",1) for rate in ("보링공","특별인부","보통인부")],
              "설치 개소 × 인력별 원단위",["육상 평지의 설치 품입니다. 조사개소 이동·수상시설·잡재료는 별도 계상합니다."]),
    ]
    drill(entries,"8-1-2","천공(토사)",[1],[
        (.16,.18,.18,.21,.39,.45,.65,.76),(.29,.35,.34,.40,.62,.72,.81,.96),
        (.21,.25,.24,.29,.53,.63,.65,.76),(.29,.35,.34,.40,.62,.73,.81,.96)
    ],[
        ("싱글 코아바렐",(.010,.025,.05,.15)),("메탈크라운비트",(.025,.05,.5,1.5)),
        ("쵸핑비트",(0,0,0,.5)),
        *((name,(.01,.025,.05,.08)) for name in ("드라이브파이프 헤드","드라이브파이프 슈","드라이브파이프"))
    ],("점토층","모래층","자갈층","호박돌층"))
    drill(entries,"8-1-3","천공(암반)",[1,2],[
        (.16,.19,.17,.21,.17,.20,.33,.39,.37,.43),(.30,.35,.31,.37,.40,.47,.53,.62,.63,.75),
        (.22,.26,.24,.28,.20,.24,.44,.51,.47,.56),(.30,.35,.31,.37,.40,.47,.53,.62,.63,.75)
    ],[
        ("더블 코아바렐",(.02,.025,.025,.04,.05)),("메탈크라운비트",(.8,1,1,0,0)),
        ("다이아몬드비트",(0,0,0,.10,.12)),("메탈 리밍쉘",(.02,.025,.025,0,0)),
        ("다이아몬드 리밍쉘",(0,0,0,.03,.04)),("코아리프터",(.10,.10,.10,.10,.10))
    ],("풍화암","연암","보통암","경암","극경암"))
    common = ("중급기술자","보링공","특별인부","보통인부")
    for code,title,page,units,materials in [
        ("8-2-1","표준관입시험",2,zip(common,(.02,.07,.06,.07)),[
            ("슈","개",.1),("샘플러","개",.015),("경유","L",1),("잡유","L",.30)]),
        ("8-2-3","자연시료 채취",3,zip(common,(.12,.22,.16,.22)),[
            ("신월튜브","개",1),("경유","L",1),("잡유","L",.60)]),
        ("8-2-4","평판재하시험",3,[("중급기술자",1.06),("초급기술자",1.88),("보통인부",2.19)],[("표준사","kg",1)]),
        ("8-2-5","동재하시험",4,[("중급기술자",.46),("초급기술자",.46),("보통인부",.46)],[]),
        ("8-2-6","정재하시험",4,[("중급기술자",4.20),("초급기술자",4.41),("보통인부",4.10)],[("단독콘","개",72)]),
    ]:
        rows = [labor(rate,"count",amount) for rate,amount in units]
        for name,unit,amount in materials:
            rows.append(resource("잡유 (경유비 비율)" if name == "잡유" else name,
                                 "경유" if name == "잡유" else name,unit,amount,"count"))
        entries.append(entry(code,title,[page],[field("count","시험·채취 횟수")],rows,
                             "시험·채취 횟수 × 회당 원단위",["별도 계상할 장비·운반·시료 처리 비용은 원본 주석을 확인합니다."]))
    for code,title,amounts in [
        ("8-3-1","굴절법 탄성파 탐사",(3.8,5.1,10.8,14.6,3.8,13.3)),
        ("8-3-2","2차원 전기비저항탐사",(3.9,5.2,10.4,20.2,6.5,16.3)),
    ]:
        names = ("기술사","특급기술자","고급기술자","중급기술자","특별인부","보통인부")
        entries.append(entry(code,title,[5],[field("length","측선 연장 (km)")],
                             [labor(rate,"length",amount) for rate,amount in zip(names,amounts,strict=True)],
                             "측선 연장 × 1km당 원단위",["측량 및 성과분석이 포함됩니다. 장비·재료는 별도 계상합니다."]))
    return entries


def survey_entries():
    labels=("고급 측량기술자","중급 측량기술자","초급 측량기술자","초급 측량기능사","측부")
    terms = [
        ("계획 준비",(.5,1,1,0,0)),("기준점 설치",(0,1,1,0,0)),
        ("세부 측량",(0,7,7,7,7)),("편집",(3,4,4,0,0)),
        ("지도원판 제작",(0,1,1,0,0)),("성과 등의 정리",(.75,1,1,0,0)),
    ]
    rows = [resource(label,rate,"인·일",basis,"area",divisor=100000,
                     corrections=["terrain","scale","operation","area-adjustment"])
            for label,values in terms for rate,basis in zip(labels,values,strict=True) if basis]
    options = [
        field("area","사업면적 (㎡)",area=True),
        field("terrain","지형 계수 K",choices=[["2.8","밀집 시가지"],["2.15","시가지"],["1","평지"],["1.25","구릉지"],["1.3","산악지"]],initial="1"),
        field("scale","축척 계수 S",choices=[["1.6","1/250"],["1","1/500"],["0.65","1/1,000"],["0.54","1/2,500"]],initial="1"),
        field("operation","작업종류 계수 T",choices=[["1","신규측량"],["1.25","수정측량"]],initial="1"),
        field("area-adjustment","작업량 계수 P",derived="survey-area"),
    ]
    result = [entry("9-3-1","지상현황측량(TS·GNSS)",[26,27,28],options,rows,
                    "작업량비 = 사업면적 ÷ 100,000 × 지형 K × 축척 S × 작업량 P × 작업종류 T",
                    ["현황측량 인력 산출입니다. 별도 기준점·수준측량, 장비, 직접경비 및 대가 적용은 사업 기준을 확인합니다."])]
    height_rows = [
        ("계획 준비",(.8,.8,0,0)),("답사·선점",(0,1.2,1.2,1.3)),("관측",(3.8,3.8,3.6,6.3)),
        ("계산",(2.1,4.1,2.1,0)),("정리·점검",(1.4,.7,0,0)),
    ]
    labels = ("특급 측량기술자", *labels[:3])
    rows = [resource(label,rate,"인·일",basis,"points",divisor=10,corrections=["terrain"])
            for label,values in height_rows for rate,basis in zip(labels,values,strict=True) if basis]
    result.append(entry("9-2-6","3급 GNSS 높이측량",[23,24],[
        field("points","관측점 수 (기지점 포함)"),
        field("terrain","지형 계수 K",choices=[["1","평지"],["1.2","산지"],["1.4","산악지"]],initial="1")],
        rows,"전체 관측점 수 ÷ 10 × 지형 K",["기지점과 구하는 점을 합한 관측점 수를 입력합니다. 장비·여비·심사 비용은 별도 계상합니다."]))
    for row in result:
        row["costRates"] = {"overhead":110,"technical":20}
    return sorted(result,key=lambda row:row["code"])


def traffic_reference_catalog():
    grades = ("기술사","특급기술자","고급기술자","중급기술자","초급기술자","보조원")
    indices = (0,1,2,3,4,6)
    basis = [
        ("서론",(.1,.3,.6,1,1.2,.6)),
        ("도시·군관리계획 개요",(.2,.6,1.2,2,2.4,1.2)),
        ("교통시설 현황분석",(1,2.4,4.5,8,9,4.5)),
        ("교통시설계획",(2.5,8,12,15.5,24,12)),
        ("교통시설운영계획",(.3,.6,1.2,3,2.4,1.2)),
        ("보고서 작성",(.2,.2,.5,.9,1,1.2)),
        ("관련 도서 작성",(.1,.2,.5,.8,1,1.1)),
    ]
    meetings = ["공청회·주민설명회","주민간담회·시민계획단","위원회심의 지원","관계기관 협의"]
    inputs = [field("area","계획면적 (㎡)",area=True),
              field("area-adjustment","면적 보정계수 α",derived="traffic-area")]
    rows = [resource(label,grade,"인·일",amount,"area-adjustment",rateIndex=index)
            for label,values in basis for grade,index,amount in zip(grades,indices,values,strict=True)]
    for index,name in enumerate(meetings):
        key = f"meetings-{index+1}"
        inputs.append(field(key,name+" 횟수",initial=0))
        rows.extend(resource(name,grade,"인·일",amount,key,rateIndex=rate_index)
                    for grade,rate_index,amount in zip(grades,indices,(2,2,2,4,4,4),strict=True))
    quote = entry("5-5","교통성 검토",[36],inputs,rows,
                  "면적 보정계수 α = (max(계획면적, 30,000) ÷ 100,000)^0.6",
                  ["2023년 표준품셈 5-5를 인용한 나라장터 공개 산출근거의 기준인원수 표입니다.",
                   "기술협의는 실제 횟수를 입력합니다. 적용비율은 사업 여건에 따라 지정합니다."])
    quote["costRates"] = {"overhead":110,"technical":20}
    return {"schema":2,"published":"2023.01","partial":True,"pageCount":None,
            "chapters":{5:"사업 인·허가"},"entries":[quote]}


def chapter_catalog(path, kind, entries):
    with pdfplumber.open(path) as pdf:
        count = len(pdf.pages)
        marker = "8-1-1" if kind=="geotechnical" else "9-1-1"
        if marker not in pdf.pages[0].extract_text():
            raise ValueError("건설공사 표준품셈 장 발췌본을 확인해 주세요.")
    return {"schema":2,"published":"2026년","pageCount":count,
            "pdfHash":hashlib.sha256(path.read_bytes()).hexdigest(),"entries":entries}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("disaster",type=Path)
    parser.add_argument("source_directory",type=Path)
    args = parser.parse_args()
    cases = [
        ("disaster",args.disaster,disaster_catalog(args.disaster)),
        *[(key,path,chapter_catalog(path,key,entries)) for key,entries in (
            ("survey",survey_entries()),("geotechnical",ground_entries())
        ) if (path:=args.source_directory/f"{key}-standard.pdf")],
    ]
    out = Path(__file__).resolve().parent
    for kind,path,catalog in cases:
        copyfile(path,out/f"{kind}-standard{path.suffix.lower()}")
        (out/f"{kind}-catalog.json").write_text(json.dumps(catalog,ensure_ascii=False,separators=(",",":"))+"\n",encoding="utf-8")
        print(kind,len(catalog["entries"]))
    traffic = out/"traffic-catalog.json"
    if not (out/"traffic-standard.pdf").exists():
        traffic.write_text(json.dumps(traffic_reference_catalog(),ensure_ascii=False,separators=(",",":"))+"\n",encoding="utf-8")
