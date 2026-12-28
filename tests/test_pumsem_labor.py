import importlib.util
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch


script = Path(__file__).resolve().parents[1] / "scripts" / "update-pumsem-labor.py"
spec = importlib.util.spec_from_file_location("pumsem_labor", script)
labor = importlib.util.module_from_spec(spec)
spec.loader.exec_module(labor)


class LaborNoticeTests(unittest.TestCase):
    def test_newest_annual_notice_and_its_own_attachment(self):
        listing = """
            <a onclick="goDetail('11');">2025년도 엔지니어링업체 임금실태조사 결과공표</a>
            <a onclick="goDetail('33');">2027년 임금실태조사 참여 안내</a>
            <a onclick="goDetail('22');">2026년도 엔지니어링업체 임금실태조사 결과공표</a>
        """
        self.assertEqual(labor.latest_notice(listing), (2026, "22"))
        detail = """
            <tr><td>임금실태조사 결과공표문.pdf</td>
              <input value='TOTALBBS,2026120101_0.pdf'/>
              <a onclick='goDownLoadView("1","22","1")'>받기</a></tr>
            <tr><td>엔지니어링+노임단가(연도별)(2026).xls</td>
              <input value='TOTALBBS,2026120102_1.xls'/>
              <a onclick='goDownLoadView("2","22","3")'>받기</a></tr>
        """
        self.assertIn("fileSeq=3&downloadFile=TOTALBBS%2C2026120102_1.xls",
                      labor.annual_workbook_url(detail, "22"))
        with self.assertRaises(ValueError):
            labor.annual_workbook_url(detail, "11")

    def test_construction_column_is_selected_by_sector_and_survey_year(self):
        cells = [
            ["단위 : 원", "", "", "", ""],
            ["년도", 2025.0, "", 2026.0, ""],
            ["기술등급", "건설", "환경", "환경", "건설"],
            *[[grade, 200000+i, 300000+i, 400000+i, 500000+i]
              for i, grade in enumerate(labor.GRADES)],
        ]
        sheet = SimpleNamespace(name="7개기술부문", nrows=len(cells), ncols=5,
                                cell_value=lambda row, col: cells[row][col])
        xlrd = SimpleNamespace(open_workbook=lambda **_: SimpleNamespace(sheets=lambda: [sheet]))
        with patch.dict(sys.modules, xlrd=xlrd):
            rates = labor.construction_rates(b"", 2026, labor.BOARD_LIST)
            self.assertEqual(rates["2027"]["rates"], list(range(500000, 500008)))
            self.assertEqual(rates["2027"]["effective"], "2027-01-01")
            with self.assertRaises(ValueError):
                labor.construction_rates(b"", 2027, labor.BOARD_LIST)
