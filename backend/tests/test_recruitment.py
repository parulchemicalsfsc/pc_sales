"""
Unit Tests for Recruitment Module Backend
==========================================
Tests candidate CRUD, validation, Google Drive URL checking, category resolution,
duplicate detection, permission enforcement, and PATCH field safety.
All database operations are mocked. No production database access is performed.
"""
import os
import time
from typing import Any, Dict, List, Optional
import unittest
from unittest.mock import MagicMock, patch

import jwt
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from rbac_utils import clear_token_cache, clear_user_permission_cache, verify_permission
from routers.recruitment import (
    ALLOWED_STATUSES,
    find_duplicate_candidates,
    resolve_category,
    router,
    validate_candidate_email,
    validate_candidate_phone,
    validate_candidate_status,
    validate_google_drive_url,
)
from supabase_db import get_db


class TestRecruitmentValidation(unittest.TestCase):
    """Test validation helper functions in isolation."""

    def test_phone_validation_valid(self):
        self.assertEqual(validate_candidate_phone("9876543210"), "9876543210")
        self.assertEqual(validate_candidate_phone("+91 98765 43210"), "9876543210")
        self.assertEqual(validate_candidate_phone("919876543210"), "9876543210")
        self.assertEqual(validate_candidate_phone("98765-43210"), "9876543210")

    def test_phone_validation_invalid(self):
        from fastapi import HTTPException
        for invalid in ["", None, "12345", "abcdefghij", "9876543210123", "+1234567890"]:
            with self.subTest(phone=invalid):
                with self.assertRaises(HTTPException) as ctx:
                    validate_candidate_phone(invalid)
                self.assertEqual(ctx.exception.status_code, 422)

    def test_email_validation(self):
        from fastapi import HTTPException
        self.assertIsNone(validate_candidate_email(None))
        self.assertIsNone(validate_candidate_email(""))
        self.assertEqual(validate_candidate_email("candidate@example.com"), "candidate@example.com")
        self.assertEqual(validate_candidate_email("USER.NAME@Domain.CO.IN"), "user.name@domain.co.in")

        with self.assertRaises(HTTPException) as ctx:
            validate_candidate_email("not-an-email")
        self.assertEqual(ctx.exception.status_code, 422)

    def test_google_drive_url_validation_valid(self):
        self.assertIsNone(validate_google_drive_url(None))
        self.assertIsNone(validate_google_drive_url(""))
        
        valid_urls = [
            "https://drive.google.com/file/d/1a2b3c4d5e/view?usp=sharing",
            "http://drive.google.com/open?id=12345678",
            "https://docs.google.com/document/d/1XyZ-987/edit",
            "https://sub.drive.google.com/file/d/abc",
        ]
        for url in valid_urls:
            with self.subTest(url=url):
                self.assertEqual(validate_google_drive_url(url), url)

    def test_google_drive_url_validation_invalid(self):
        from fastapi import HTTPException
        invalid_urls = [
            "ftp://drive.google.com/file",
            "https://dropbox.com/s/12345/resume.pdf",
            "https://malicious.com/drive.google.com/file",
            "https://drive.google.com.attacker.com/file",
            "just_a_string",
            "http://google.com/something_else",
        ]
        for url in invalid_urls:
            with self.subTest(url=url):
                with self.assertRaises(HTTPException) as ctx:
                    validate_google_drive_url(url)
                self.assertEqual(ctx.exception.status_code, 422)

    def test_status_validation(self):
        from fastapi import HTTPException
        self.assertEqual(validate_candidate_status(None), "Lead Generated")
        for s in ALLOWED_STATUSES:
            self.assertEqual(validate_candidate_status(s), s)

        with self.assertRaises(HTTPException) as ctx:
            validate_candidate_status("UnknownStatus")
        self.assertEqual(ctx.exception.status_code, 422)


class MockQueryBuilder:
    """Mock builder for chaining SupabaseTable queries."""
    def __init__(self, select_data=None, count=None, insert_return=None, update_return=None):
        self.select_data = select_data if select_data is not None else []
        self.count = count if count is not None else len(self.select_data)
        self.insert_return = insert_return
        self.update_return = update_return
        self.inserted_data = None
        self.updated_data = None
        self._is_insert = False
        self._is_update = False

    def select(self, *args, **kwargs):
        return self

    def eq(self, *args, **kwargs):
        return self

    def neq(self, *args, **kwargs):
        return self

    def not_null(self, *args, **kwargs):
        return self

    def lt(self, *args, **kwargs):
        return self

    def gt(self, *args, **kwargs):
        return self

    def lte(self, *args, **kwargs):
        return self

    def gte(self, *args, **kwargs):
        return self

    def is_(self, *args, **kwargs):
        return self

    def in_(self, *args, **kwargs):
        return self

    def or_(self, *args, **kwargs):
        return self

    def order(self, *args, **kwargs):
        return self

    def range(self, *args, **kwargs):
        return self

    def limit(self, *args, **kwargs):
        return self

    def insert(self, data, *args, **kwargs):
        self._is_insert = True
        self.inserted_data = data
        return self

    def update(self, data, *args, **kwargs):
        self._is_update = True
        self.updated_data = data
        return self

    def execute(self):
        res = MagicMock()
        if self._is_insert:
            if self.insert_return is not None:
                res.data = self.insert_return if isinstance(self.insert_return, list) else [self.insert_return]
            elif isinstance(self.inserted_data, list):
                res.data = self.inserted_data
            else:
                res.data = [self.inserted_data]
            res.count = len(res.data)
        elif self._is_update:
            if self.update_return is not None:
                res.data = self.update_return if isinstance(self.update_return, list) else [self.update_return]
            else:
                res.data = self.select_data
            res.count = len(res.data)
        else:
            res.data = self.select_data
            res.count = self.count
        return res



class SmartTableMock:
    """Smart router for mock_db.table that defaults app_users to active user unless overridden."""
    def __init__(self, test_case):
        self.test_case = test_case
        self.return_value = MockQueryBuilder()
        self.side_effect = None

    def __call__(self, table_name, *args, **kwargs):
        if table_name == "app_users":
            if hasattr(self.test_case, "app_user_override") and self.test_case.app_user_override is not None:
                return MockQueryBuilder(select_data=self.test_case.app_user_override)
            return MockQueryBuilder(select_data=[{"email": "admin@parulchem.com", "role": "admin", "is_active": True}])
        if self.side_effect:
            return self.side_effect(table_name, *args, **kwargs)
        return self.return_value


class TestRecruitmentApiEndpoints(unittest.TestCase):
    """Test FastAPI recruitment endpoints with mocked Supabase client and RBAC dependencies."""

    def setUp(self):
        self.app = FastAPI()
        self.app.include_router(router, prefix="/api/recruitment")

        self.mock_db = MagicMock()
        self.mock_db.table = SmartTableMock(self)
        self.app_user_override = None
        self.app.dependency_overrides[get_db] = lambda: self.mock_db
        self.client = TestClient(self.app)

        self.test_jwt_secret = "test-jwt-secret-key-at-least-32-chars-long-recruitment-test-123456"
        os.environ["SUPABASE_JWT_SECRET"] = self.test_jwt_secret
        clear_token_cache()
        clear_user_permission_cache()

        now = int(time.time())
        admin_payload = {
            "sub": "user-uuid-admin-1",
            "email": "admin@parulchem.com",
            "aud": "authenticated",
            "exp": now + 3600,
            "iat": now,
        }
        self.admin_token = jwt.encode(admin_payload, self.test_jwt_secret, algorithm="HS256")
        self.admin_headers = {
            "Authorization": f"Bearer {self.admin_token}",
            "x-user-email": "admin@parulchem.com",
        }
        self.unauth_headers = {}

    def tearDown(self):
        self.app.dependency_overrides.clear()
        clear_token_cache()
        clear_user_permission_cache()

    def create_test_token(self, email: str, secret: Optional[str] = None, exp_offset: int = 3600) -> str:
        sec = secret or self.test_jwt_secret
        now = int(time.time())
        payload = {
            "sub": f"uuid-{email}",
            "email": email,
            "aud": "authenticated",
            "exp": now + exp_offset,
            "iat": now,
        }
        return jwt.encode(payload, sec, algorithm="HS256")

    @patch("rbac_utils.get_user_permissions")
    def test_unauthorized_missing_email_header(self, mock_perms):
        """Requests without Authorization Bearer token receive 401."""
        res = self.client.get("/api/recruitment/categories")
        self.assertEqual(res.status_code, 401)
        self.assertIn("Missing Bearer token", res.json()["detail"])

        res_post = self.client.post("/api/recruitment/leads", json={"candidate_name": "Test", "phone": "9876543210"})
        self.assertEqual(res_post.status_code, 401)

    @patch("rbac_utils.get_user_permissions")
    def test_forbidden_missing_permission(self, mock_perms):
        """User without view_recruitment or manage_recruitment receives 403."""
        mock_perms.return_value = {"create_sale"}  # missing recruitment permissions
        user_headers = {"Authorization": f"Bearer {self.create_test_token('user@parulchem.com')}"}

        res = self.client.get("/api/recruitment/categories", headers=user_headers)
        self.assertEqual(res.status_code, 403)
        self.assertIn("Missing permission", res.json()["detail"])

        res_post = self.client.post(
            "/api/recruitment/leads",
            json={"candidate_name": "Test", "phone": "9876543210"},
            headers=user_headers,
        )
        self.assertEqual(res_post.status_code, 403)

    @patch("rbac_utils.get_user_permissions")
    def test_get_categories_success(self, mock_perms):
        """Test listing active categories."""
        mock_perms.return_value = {"view_recruitment"}
        categories_data = [
            {"category_id": 1, "name": "Sales Executive", "is_active": True},
            {"category_id": 2, "name": "Telecaller", "is_active": True},
        ]
        self.mock_db.table.return_value = MockQueryBuilder(select_data=categories_data)

        res = self.client.get("/api/recruitment/categories", headers=self.admin_headers)
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(len(data), 2)
        self.assertEqual(data[0]["name"], "Sales Executive")

    @patch("rbac_utils.get_user_permissions")
    def test_get_leads_pagination_and_search(self, mock_perms):
        """Test listing candidates with pagination and search."""
        mock_perms.return_value = {"view_recruitment"}
        leads_data = [
            {
                "lead_id": 1,
                "lead_code": "REC-0001",
                "candidate_name": "Ramesh Patel",
                "phone": "9876543210",
                "status": "Lead Generated",
            }
        ]
        self.mock_db.table.return_value = MockQueryBuilder(select_data=leads_data, count=1)

        res = self.client.get(
            "/api/recruitment/leads?limit=10&offset=0&search=Ramesh",
            headers=self.admin_headers,
        )
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertEqual(body["total"], 1)
        self.assertEqual(body["limit"], 10)
        self.assertEqual(len(body["leads"]), 1)
        self.assertEqual(body["leads"][0]["lead_code"], "REC-0001")

    @patch("rbac_utils.get_user_permissions")
    def test_get_single_lead_not_found(self, mock_perms):
        """Test 404 response for nonexistent lead."""
        mock_perms.return_value = {"view_recruitment"}
        self.mock_db.table.return_value = MockQueryBuilder(select_data=[])

        res = self.client.get("/api/recruitment/leads/9999", headers=self.admin_headers)
        self.assertEqual(res.status_code, 404)
        self.assertIn("not found", res.json()["detail"])

    @patch("rbac_utils.get_user_permissions")
    def test_check_duplicate_endpoint(self, mock_perms):
        """Test /api/recruitment/leads/check-duplicate returns correct duplicate matches."""
        mock_perms.return_value = {"view_recruitment"}
        existing_lead = {
            "lead_id": 5,
            "lead_code": "REC-0005",
            "candidate_name": "Suresh Shah",
            "phone": "9876543210",
            "email": "suresh@example.com",
        }
        self.mock_db.table.return_value = MockQueryBuilder(select_data=[existing_lead])

        res = self.client.get(
            "/api/recruitment/leads/check-duplicate?phone=9876543210",
            headers=self.admin_headers,
        )
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertTrue(body["duplicate_found"])
        self.assertEqual(len(body["matches"]), 1)
        self.assertEqual(body["matches"][0]["lead_code"], "REC-0005")

    @patch("rbac_utils.get_user_permissions")
    def test_create_lead_success_and_code_omitted(self, mock_perms):
        """
        Verify that candidate creation succeeds, lead_code is omitted from the insert
        so the database trigger populates it, and created_by uses the verified identity.
        """
        mock_perms.return_value = {"manage_recruitment"}

        cat_builder = MockQueryBuilder(select_data=[{"category_id": 1, "name": "Sales Executive", "is_active": True}])
        leads_builder = MockQueryBuilder(
            select_data=[],  # duplicate queries find 0 records
            insert_return=[{
                "lead_id": 42,
                "lead_code": "REC-0042",  # Populated by PostgreSQL trigger
                "candidate_name": "Pooja Shah",
                "phone": "9876543210",
                "category_id": 1,
                "category_name": "Sales Executive",
                "status": "Lead Generated",
                "created_by": "admin@parulchem.com",
            }]
        )
        activity_builder = MockQueryBuilder(insert_return=[{"activity_id": 101}])

        def table_router(table_name):
            if table_name == "recruitment_categories":
                return cat_builder
            elif table_name == "recruitment_activities":
                return activity_builder
            elif table_name == "recruitment_leads":
                return leads_builder
            return MockQueryBuilder()

        self.mock_db.table.side_effect = table_router

        payload = {
            "candidate_name": "Pooja Shah",
            "phone": "+91 98765 43210",
            "email": "pooja@example.com",
            "category_id": 1,
            "resume_url": "https://drive.google.com/file/d/1abcdef12345/view",
            "total_experience_years": 3.5,
            "current_ctc": 450000,
            "expected_ctc": 600000,
        }

        res = self.client.post("/api/recruitment/leads", json=payload, headers=self.admin_headers)
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data["lead_id"], 42)
        self.assertEqual(data["lead_code"], "REC-0042")
        self.assertEqual(data["category_name"], "Sales Executive")

        # Verify that lead_code was NOT passed in the DB insert payload
        inserted = leads_builder.inserted_data
        if isinstance(inserted, list):
            inserted = inserted[0]
        self.assertNotIn("lead_code", inserted)
        self.assertEqual(inserted["phone"], "9876543210")
        self.assertEqual(inserted["created_by"], "admin@parulchem.com")

    @patch("rbac_utils.get_user_permissions")
    def test_create_lead_duplicate_conflict_409(self, mock_perms):
        """Verify 409 Conflict when a duplicate phone exists and allow_duplicate is False."""
        mock_perms.return_value = {"manage_recruitment"}

        cat_builder = MockQueryBuilder(select_data=[{"category_id": 1, "name": "Sales Executive", "is_active": True}])
        existing_dup = [{
            "lead_id": 5,
            "lead_code": "REC-0005",
            "candidate_name": "Existing Candidate",
            "phone": "9876543210",
            "email": "existing@example.com",
        }]
        leads_builder = MockQueryBuilder(select_data=existing_dup)

        def table_router(table_name):
            if table_name == "recruitment_categories":
                return cat_builder
            elif table_name == "recruitment_leads":
                return leads_builder
            return MockQueryBuilder()

        self.mock_db.table.side_effect = table_router

        payload = {
            "candidate_name": "New Candidate",
            "phone": "9876543210",
            "allow_duplicate": False,
        }

        res = self.client.post("/api/recruitment/leads", json=payload, headers=self.admin_headers)
        self.assertEqual(res.status_code, 409)
        body = res.json()["detail"]
        self.assertEqual(body["code"], "DUPLICATE_CANDIDATE")
        self.assertEqual(body["existing_candidate"]["lead_id"], 5)

    @patch("rbac_utils.get_user_permissions")
    def test_create_lead_duplicate_allow_duplicate_success(self, mock_perms):
        """Verify candidate creation proceeds when allow_duplicate is True despite duplicate."""
        mock_perms.return_value = {"manage_recruitment"}

        cat_builder = MockQueryBuilder(select_data=[{"category_id": 1, "name": "Sales Executive", "is_active": True}])
        existing_dup = [{
            "lead_id": 5,
            "lead_code": "REC-0005",
            "candidate_name": "Existing Candidate",
            "phone": "9876543210",
        }]
        leads_builder = MockQueryBuilder(
            select_data=existing_dup,
            insert_return=[{
                "lead_id": 6,
                "lead_code": "REC-0006",
                "candidate_name": "Second Candidate Same Phone",
                "phone": "9876543210",
                "created_by": "admin@parulchem.com",
            }]
        )

        def table_router(table_name):
            if table_name == "recruitment_categories":
                return cat_builder
            elif table_name == "recruitment_leads":
                return leads_builder
            return MockQueryBuilder()

        self.mock_db.table.side_effect = table_router

        payload = {
            "candidate_name": "Second Candidate Same Phone",
            "phone": "9876543210",
            "allow_duplicate": True,  # User explicitly confirms creating duplicate
        }

        res = self.client.post("/api/recruitment/leads", json=payload, headers=self.admin_headers)
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["lead_id"], 6)

    @patch("rbac_utils.get_user_permissions")
    def test_create_lead_invalid_category_400(self, mock_perms):
        """Verify 400 Bad Request when category_id does not exist."""
        mock_perms.return_value = {"manage_recruitment"}
        self.mock_db.table.return_value = MockQueryBuilder(select_data=[])

        payload = {
            "candidate_name": "Anil Verma",
            "phone": "9876543210",
            "category_id": 9999,
        }
        res = self.client.post("/api/recruitment/leads", json=payload, headers=self.admin_headers)
        self.assertEqual(res.status_code, 400)
        self.assertIn("does not exist", res.json()["detail"])

    @patch("rbac_utils.get_user_permissions")
    def test_patch_lead_omitted_fields_and_forbidden_fields(self, mock_perms):
        """
        Verify that PATCH only updates provided fields, does NOT overwrite omitted fields,
        and refuses to let the client modify lead_id, lead_code, or created_by.
        """
        mock_perms.return_value = {"manage_recruitment"}

        existing_lead = {
            "lead_id": 10,
            "lead_code": "REC-0010",
            "candidate_name": "Deepak Joshi",
            "phone": "9876543210",
            "status": "Lead Generated",
            "created_by": "original_creator@parulchem.com",
            "city": "Ahmedabad",
        }

        leads_builder = MockQueryBuilder(
            select_data=[existing_lead],
            update_return=[{**existing_lead, "status": "Shortlisted"}]
        )
        activity_builder = MockQueryBuilder(insert_return=[{"activity_id": 202}])

        def dynamic_router(table_name):
            if table_name == "recruitment_leads":
                return leads_builder
            elif table_name == "recruitment_activities":
                return activity_builder
            return MockQueryBuilder()

        self.mock_db.table.side_effect = dynamic_router

        # Attempt to modify status and also maliciously alter lead_code and created_by
        patch_payload = {
            "status": "Shortlisted",
            "lead_code": "HACKED-CODE",
            "created_by": "hacker@evil.com",
            "lead_id": 9999,
        }

        res = self.client.patch("/api/recruitment/leads/10", json=patch_payload, headers=self.admin_headers)
        self.assertEqual(res.status_code, 200)

        # Inspect updated_data sent to DB
        updated = leads_builder.updated_data
        self.assertEqual(updated["status"], "Shortlisted")
        self.assertNotIn("lead_code", updated)
        self.assertNotIn("created_by", updated)
        self.assertNotIn("lead_id", updated)
        self.assertNotIn("city", updated)  # city was omitted in PATCH, so untouched!
        self.assertIn("updated_at", updated)

    @patch("rbac_utils.get_user_permissions")
    def test_create_lead_inactive_category_400(self, mock_perms):
        """Verify 400 Bad Request when category is inactive."""
        mock_perms.return_value = {"manage_recruitment"}
        self.mock_db.table.return_value = MockQueryBuilder(
            select_data=[{"category_id": 3, "name": "Field Officer", "is_active": False}]
        )

        payload = {
            "candidate_name": "Test Inactive",
            "phone": "9876543210",
            "category_id": 3,
        }
        res = self.client.post("/api/recruitment/leads", json=payload, headers=self.admin_headers)
        self.assertEqual(res.status_code, 400)
        self.assertIn("inactive", res.json()["detail"])

    @patch("rbac_utils.get_user_permissions")
    def test_patch_lead_invalid_resume_url_422(self, mock_perms):
        """Verify 422 when updating lead with non-Google Drive resume URL."""
        mock_perms.return_value = {"manage_recruitment"}
        existing_lead = {"lead_id": 1, "candidate_name": "Test", "phone": "9876543210"}
        self.mock_db.table.return_value = MockQueryBuilder(select_data=[existing_lead])

        res = self.client.patch(
            "/api/recruitment/leads/1",
            json={"resume_url": "https://dropbox.com/my-resume.pdf"},
            headers=self.admin_headers,
        )
        self.assertEqual(res.status_code, 422)
        self.assertIn("Google Drive", res.json()["detail"])

    @patch("rbac_utils.get_user_permissions")
    def test_patch_lead_not_found_404(self, mock_perms):
        """Verify 404 when updating nonexistent candidate."""
        mock_perms.return_value = {"manage_recruitment"}
        self.mock_db.table.return_value = MockQueryBuilder(select_data=[])

        res = self.client.patch(
            "/api/recruitment/leads/9999",
            json={"status": "Shortlisted"},
            headers=self.admin_headers,
        )
        self.assertEqual(res.status_code, 404)

    @patch("rbac_utils.get_user_permissions")
    def test_patch_lead_update_category_consistency(self, mock_perms):
        """Verify updating category_id in PATCH keeps category_name consistent."""
        mock_perms.return_value = {"manage_recruitment"}
        existing_lead = {
            "lead_id": 2,
            "candidate_name": "Kiran Shah",
            "phone": "9876543210",
            "category_id": 1,
            "category_name": "Sales Executive",
        }
        cat_builder = MockQueryBuilder(select_data=[{"category_id": 2, "name": "Telecaller", "is_active": True}])
        leads_builder = MockQueryBuilder(
            select_data=[existing_lead],
            update_return=[{**existing_lead, "category_id": 2, "category_name": "Telecaller"}]
        )

        def table_router(table_name):
            if table_name == "recruitment_categories":
                return cat_builder
            elif table_name == "recruitment_leads":
                return leads_builder
            return MockQueryBuilder()

        self.mock_db.table.side_effect = table_router

        res = self.client.patch(
            "/api/recruitment/leads/2",
            json={"category_id": 2},
            headers=self.admin_headers,
        )
        self.assertEqual(res.status_code, 200)
        updated = leads_builder.updated_data
        self.assertEqual(updated["category_id"], 2)
        self.assertEqual(updated["category_name"], "Telecaller")

    # ─── Phase 3.2: Status Transitions, Activities, Follow-ups & Security ─────

    @patch("rbac_utils.get_user_permissions")
    def test_status_change_success(self, mock_perms):
        """Verify dedicated status change endpoint updates lead and logs activity."""
        mock_perms.return_value = {"manage_recruitment"}
        existing_lead = {
            "lead_id": 10,
            "candidate_name": "Ramesh Patel",
            "status": "Lead Generated",
            "phone": "9876543210",
        }
        updated_lead = {**existing_lead, "status": "Shortlisted", "status_notes": "Passed technical test"}
        lead_builder = MockQueryBuilder(select_data=[existing_lead], update_return=[updated_lead])
        act_builder = MockQueryBuilder(insert_return=[{"activity_id": 101, "activity_type": "Status Change"}])

        def table_router(table_name):
            if table_name == "recruitment_leads":
                return lead_builder
            elif table_name == "recruitment_activities":
                return act_builder
            return MockQueryBuilder()

        self.mock_db.table.side_effect = table_router

        res = self.client.post(
            "/api/recruitment/leads/10/status",
            json={
                "status": "Shortlisted",
                "status_notes": "Passed technical test",
                "follow_up_date": "2026-11-01",
            },
            headers=self.admin_headers,
        )
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertTrue(body["success"])
        self.assertTrue(body["activity_logged"])
        self.assertEqual(body["lead"]["status"], "Shortlisted")

        # Verify activity was recorded with old/new status and trusted logged_by
        act_data = act_builder.inserted_data
        self.assertEqual(act_data["activity_type"], "Status Change")
        self.assertEqual(act_data["old_status"], "Lead Generated")
        self.assertEqual(act_data["new_status"], "Shortlisted")
        self.assertEqual(act_data["logged_by"], "admin@parulchem.com")
        self.assertEqual(act_data["follow_up_date"], "2026-11-01")

    @patch("rbac_utils.get_user_permissions")
    def test_status_change_invalid_status_422(self, mock_perms):
        """Verify 422 when attempting status change to an unpermitted status."""
        mock_perms.return_value = {"manage_recruitment"}
        existing_lead = {"lead_id": 10, "candidate_name": "Ramesh", "status": "Lead Generated"}
        self.mock_db.table.return_value = MockQueryBuilder(select_data=[existing_lead])

        res = self.client.post(
            "/api/recruitment/leads/10/status",
            json={"status": "HiredDirectly"},
            headers=self.admin_headers,
        )
        self.assertEqual(res.status_code, 422)
        self.assertIn("Invalid status", res.json()["detail"])

    @patch("rbac_utils.get_user_permissions")
    def test_status_change_missing_candidate_404(self, mock_perms):
        """Verify 404 when attempting status change on nonexistent candidate."""
        mock_perms.return_value = {"manage_recruitment"}
        self.mock_db.table.return_value = MockQueryBuilder(select_data=[])

        res = self.client.post(
            "/api/recruitment/leads/9999/status",
            json={"status": "Shortlisted"},
            headers=self.admin_headers,
        )
        self.assertEqual(res.status_code, 404)

    @patch("rbac_utils.get_user_permissions")
    def test_status_change_activity_failure_explicit_handling(self, mock_perms):
        """Verify explicit fallback when lead updates but activity logging fails across REST calls."""
        mock_perms.return_value = {"manage_recruitment"}
        existing_lead = {"lead_id": 10, "status": "Lead Generated"}
        updated_lead = {**existing_lead, "status": "Rejected"}
        lead_builder = MockQueryBuilder(select_data=[existing_lead], update_return=[updated_lead])

        # Faulty activity builder that raises an exception on execute()
        failing_act_builder = MockQueryBuilder()
        failing_act_builder.execute = MagicMock(side_effect=Exception("Database connection timeout"))

        def table_router(table_name):
            if table_name == "recruitment_leads":
                return lead_builder
            elif table_name == "recruitment_activities":
                return failing_act_builder
            return MockQueryBuilder()

        self.mock_db.table.side_effect = table_router

        res = self.client.post(
            "/api/recruitment/leads/10/status",
            json={"status": "Rejected"},
            headers=self.admin_headers,
        )
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertTrue(body["success"])
        self.assertFalse(body["activity_logged"])
        self.assertIn("Database connection timeout", body["activity_error"])

    @patch("rbac_utils.get_user_permissions")
    def test_status_change_db_failure_500(self, mock_perms):
        """Verify 500 when lead update itself fails in the database."""
        mock_perms.return_value = {"manage_recruitment"}
        existing_lead = {"lead_id": 10, "status": "Lead Generated"}
        failing_lead_builder = MockQueryBuilder(select_data=[existing_lead])
        failing_lead_builder.update = MagicMock(return_value=failing_lead_builder)
        failing_lead_builder.execute = MagicMock(side_effect=Exception("PostgreSQL deadlock error"))
        self.mock_db.table.return_value = failing_lead_builder

        res = self.client.post(
            "/api/recruitment/leads/10/status",
            json={"status": "Shortlisted"},
            headers=self.admin_headers,
        )
        self.assertEqual(res.status_code, 500)

    @patch("rbac_utils.get_user_permissions")
    def test_status_change_insufficient_permission_403(self, mock_perms):
        """Verify 403 when user with only view_recruitment attempts status change."""
        mock_perms.return_value = {"view_recruitment"}
        res = self.client.post(
            "/api/recruitment/leads/10/status",
            json={"status": "Shortlisted"},
            headers=self.admin_headers,
        )
        self.assertEqual(res.status_code, 403)

    @patch("rbac_utils.get_user_permissions")
    def test_record_activity_success(self, mock_perms):
        """Verify recording an activity (Call/Note) and synchronizing follow_up_date."""
        mock_perms.return_value = {"manage_recruitment"}
        existing_lead = {"lead_id": 5, "candidate_name": "Pooja Shah", "status": "Shortlisted"}
        lead_builder = MockQueryBuilder(select_data=[existing_lead], update_return=[existing_lead])
        act_return = {
            "activity_id": 50,
            "lead_id": 5,
            "activity_type": "Call",
            "summary": "Technical interview scheduled",
            "logged_by": "admin@parulchem.com",
            "follow_up_date": "2026-11-10",
        }
        act_builder = MockQueryBuilder(insert_return=[act_return])

        def table_router(table_name):
            if table_name == "recruitment_leads":
                return lead_builder
            elif table_name == "recruitment_activities":
                return act_builder
            return MockQueryBuilder()

        self.mock_db.table.side_effect = table_router

        payload = {
            "activity_type": "Call",
            "summary": "Technical interview scheduled",
            "details": "Candidate available on Monday at 3 PM",
            "outcome": "Interview confirmed",
            "next_action": "Send Google Meet invite",
            "follow_up_date": "2026-11-10",
        }
        res = self.client.post("/api/recruitment/leads/5/activities", json=payload, headers=self.admin_headers)
        self.assertEqual(res.status_code, 201)
        created = res.json()
        self.assertEqual(created["activity_type"], "Call")
        self.assertEqual(created["logged_by"], "admin@parulchem.com")

        # Verify lead follow_up_date synchronization
        self.assertEqual(lead_builder.updated_data["follow_up_date"], "2026-11-10")

    @patch("rbac_utils.get_user_permissions")
    def test_record_activity_invalid_type_422(self, mock_perms):
        """Verify 422 when providing an unknown activity type."""
        mock_perms.return_value = {"manage_recruitment"}
        existing_lead = {"lead_id": 5, "candidate_name": "Pooja"}
        self.mock_db.table.return_value = MockQueryBuilder(select_data=[existing_lead])

        payload = {"activity_type": "InvalidActivityType", "summary": "Valid summary"}
        res = self.client.post("/api/recruitment/leads/5/activities", json=payload, headers=self.admin_headers)
        self.assertEqual(res.status_code, 422)
        self.assertIn("Invalid activity type", res.json()["detail"])

    @patch("rbac_utils.get_user_permissions")
    def test_record_activity_missing_candidate_404(self, mock_perms):
        """Verify 404 when recording activity for missing candidate."""
        mock_perms.return_value = {"manage_recruitment"}
        self.mock_db.table.return_value = MockQueryBuilder(select_data=[])

        payload = {"activity_type": "Note", "summary": "Note content"}
        res = self.client.post("/api/recruitment/leads/9999/activities", json=payload, headers=self.admin_headers)
        self.assertEqual(res.status_code, 404)

    @patch("rbac_utils.get_user_permissions")
    def test_record_activity_empty_summary_422(self, mock_perms):
        """Verify 422 when activity summary is empty."""
        mock_perms.return_value = {"manage_recruitment"}
        existing_lead = {"lead_id": 5}
        self.mock_db.table.return_value = MockQueryBuilder(select_data=[existing_lead])

        payload = {"activity_type": "Note", "summary": "   "}
        res = self.client.post("/api/recruitment/leads/5/activities", json=payload, headers=self.admin_headers)
        self.assertEqual(res.status_code, 422)

    @patch("rbac_utils.get_user_permissions")
    def test_record_activity_insufficient_permission_403(self, mock_perms):
        """Verify 403 when user lacks manage_recruitment to record activity."""
        mock_perms.return_value = {"view_recruitment"}
        res = self.client.post(
            "/api/recruitment/leads/5/activities",
            json={"activity_type": "Note", "summary": "Attempted note"},
            headers=self.admin_headers,
        )
        self.assertEqual(res.status_code, 403)

    @patch("rbac_utils.get_user_permissions")
    def test_get_activities_chronological_ordering(self, mock_perms):
        """Verify retrieving candidate activities with asc/desc chronological ordering."""
        mock_perms.return_value = {"view_recruitment"}
        existing_lead = {"lead_id": 3, "candidate_name": "Amit Sharma", "lead_code": "REC-000003"}
        activities = [
            {"activity_id": 1, "lead_id": 3, "activity_type": "Creation", "logged_at": "2026-10-01T10:00:00Z"},
            {"activity_id": 2, "lead_id": 3, "activity_type": "Call", "logged_at": "2026-10-05T12:00:00Z"},
            {"activity_id": 3, "lead_id": 3, "activity_type": "Status Change", "logged_at": "2026-10-10T15:00:00Z"},
        ]

        lead_builder = MockQueryBuilder(select_data=[existing_lead])
        act_builder = MockQueryBuilder(select_data=activities, count=3)

        def table_router(table_name):
            if table_name == "recruitment_leads":
                return lead_builder
            elif table_name == "recruitment_activities":
                return act_builder
            return MockQueryBuilder()

        self.mock_db.table.side_effect = table_router

        # Test asc
        res_asc = self.client.get("/api/recruitment/leads/3/activities?order=asc", headers=self.admin_headers)
        self.assertEqual(res_asc.status_code, 200)
        body_asc = res_asc.json()
        self.assertEqual(body_asc["order"], "asc")
        self.assertEqual(len(body_asc["activities"]), 3)

        # Test desc
        res_desc = self.client.get("/api/recruitment/leads/3/activities?order=desc", headers=self.admin_headers)
        self.assertEqual(res_desc.status_code, 200)
        body_desc = res_desc.json()
        self.assertEqual(body_desc["order"], "desc")

    @patch("rbac_utils.get_user_permissions")
    def test_get_activities_invalid_order_422(self, mock_perms):
        """Verify 422 when invalid order query parameter is supplied."""
        mock_perms.return_value = {"view_recruitment"}
        res = self.client.get("/api/recruitment/leads/3/activities?order=random", headers=self.admin_headers)
        self.assertEqual(res.status_code, 422)

    @patch("rbac_utils.get_user_permissions")
    def test_get_activities_missing_candidate_404(self, mock_perms):
        """Verify 404 when retrieving activities for nonexistent candidate."""
        mock_perms.return_value = {"view_recruitment"}
        self.mock_db.table.return_value = MockQueryBuilder(select_data=[])
        res = self.client.get("/api/recruitment/leads/9999/activities", headers=self.admin_headers)
        self.assertEqual(res.status_code, 404)

    def test_get_activities_unauthorized_401(self):
        """Verify 401 when fetching activities without authentication."""
        res = self.client.get("/api/recruitment/leads/1/activities")
        self.assertEqual(res.status_code, 401)

    def test_activity_immutability_put_patch_delete_405(self):
        """Verify that attempting to update or delete activity history is rejected (405 / 404)."""
        # Test PUT and DELETE on candidate activities collection -> 405 Method Not Allowed
        res_put_col = self.client.put("/api/recruitment/leads/1/activities", json={}, headers=self.admin_headers)
        self.assertEqual(res_put_col.status_code, 405)

        res_del_col = self.client.delete("/api/recruitment/leads/1/activities", headers=self.admin_headers)
        self.assertEqual(res_del_col.status_code, 405)

        # Test PUT, PATCH, and DELETE on individual activity item -> 404 / 405 (no mutation endpoints exposed)
        res_put_item = self.client.put("/api/recruitment/leads/1/activities/10", json={}, headers=self.admin_headers)
        self.assertIn(res_put_item.status_code, (404, 405))

        res_patch = self.client.patch("/api/recruitment/leads/1/activities/10", json={}, headers=self.admin_headers)
        self.assertIn(res_patch.status_code, (404, 405))

        res_del_item = self.client.delete("/api/recruitment/leads/1/activities/10", headers=self.admin_headers)
        self.assertIn(res_del_item.status_code, (404, 405))

    @patch("rbac_utils.get_user_permissions")
    def test_identity_spoofing_prevented_in_activity_recording(self, mock_perms):
        """Verify clients cannot forge logged_by or created_by in activity payload."""
        mock_perms.return_value = {"manage_recruitment"}
        existing_lead = {"lead_id": 7, "status": "Shortlisted"}
        lead_builder = MockQueryBuilder(select_data=[existing_lead])
        act_builder = MockQueryBuilder(insert_return=[{"activity_id": 99}])

        def table_router(table_name):
            if table_name == "recruitment_leads":
                return lead_builder
            elif table_name == "recruitment_activities":
                return act_builder
            return MockQueryBuilder()

        self.mock_db.table.side_effect = table_router

        # Attempt to spoof identity in request body
        spoofed_payload = {
            "activity_type": "Note",
            "summary": "Candidate call details",
            "logged_by": "spoofed_executive@parulchem.com",
            "created_by": "spoofed_executive@parulchem.com",
        }
        res = self.client.post("/api/recruitment/leads/7/activities", json=spoofed_payload, headers=self.admin_headers)
        self.assertEqual(res.status_code, 201)

        # Verify backend ignored spoofed values and strictly recorded current_user
        inserted = act_builder.inserted_data
        self.assertEqual(inserted["logged_by"], "admin@parulchem.com")
        self.assertNotEqual(inserted["logged_by"], "spoofed_executive@parulchem.com")

    @patch("rbac_utils.get_user_permissions")
    def test_identity_spoofing_prevented_in_status_change(self, mock_perms):
        """Verify clients cannot forge logged_by identity in status change payload."""
        mock_perms.return_value = {"manage_recruitment"}
        existing_lead = {"lead_id": 7, "status": "Lead Generated"}
        lead_builder = MockQueryBuilder(select_data=[existing_lead], update_return=[{**existing_lead, "status": "Rejected"}])
        act_builder = MockQueryBuilder(insert_return=[{"activity_id": 100}])

        def table_router(table_name):
            if table_name == "recruitment_leads":
                return lead_builder
            elif table_name == "recruitment_activities":
                return act_builder
            return MockQueryBuilder()

        self.mock_db.table.side_effect = table_router

        spoofed_payload = {
            "status": "Rejected",
            "status_notes": "Not qualified",
            "logged_by": "unauthorized_forger@parulchem.com",
        }
        res = self.client.post("/api/recruitment/leads/7/status", json=spoofed_payload, headers=self.admin_headers)
        self.assertEqual(res.status_code, 200)

        inserted = act_builder.inserted_data
        self.assertEqual(inserted["logged_by"], "admin@parulchem.com")
        self.assertNotEqual(inserted["logged_by"], "unauthorized_forger@parulchem.com")

    @patch("rbac_utils.get_user_permissions")
    def test_get_follow_ups_filter_types(self, mock_perms):
        """Verify /leads/follow-ups supports overdue, today, upcoming, and all filters."""
        mock_perms.return_value = {"view_recruitment"}
        sample_follow_ups = [
            {"lead_id": 1, "candidate_name": "Overdue Lead", "follow_up_date": "2026-10-15"},
            {"lead_id": 2, "candidate_name": "Today Lead", "follow_up_date": "2026-10-22"},
            {"lead_id": 3, "candidate_name": "Upcoming Lead", "follow_up_date": "2026-10-29"},
        ]
        self.mock_db.table.return_value = MockQueryBuilder(select_data=sample_follow_ups, count=3)

        for filter_type in ("all", "overdue", "today", "upcoming"):
            res = self.client.get(
                f"/api/recruitment/leads/follow-ups?filter_type={filter_type}&reference_date=2026-10-22",
                headers=self.admin_headers,
            )
            self.assertEqual(res.status_code, 200)
            data = res.json()
            self.assertEqual(data["filter_type"], filter_type)
            self.assertEqual(data["reference_date"], "2026-10-22")

        # Invalid filter type returns 422
        res_invalid = self.client.get(
            "/api/recruitment/leads/follow-ups?filter_type=invalid_type",
            headers=self.admin_headers,
        )
        self.assertEqual(res_invalid.status_code, 422)

    @patch("rbac_utils.get_user_permissions")
    def test_get_leads_follow_up_filter(self, mock_perms):
        """Verify /leads accepts follow_up query parameter (overdue, today, upcoming)."""
        mock_perms.return_value = {"view_recruitment"}
        self.mock_db.table.return_value = MockQueryBuilder(select_data=[], count=0)

        for follow_up in ("overdue", "today", "upcoming", "has_follow_up"):
            res = self.client.get(f"/api/recruitment/leads?follow_up={follow_up}", headers=self.admin_headers)
            self.assertEqual(res.status_code, 200)

        res_bad = self.client.get("/api/recruitment/leads?follow_up=bad_param", headers=self.admin_headers)
        self.assertEqual(res_bad.status_code, 422)

    # =========================================================================
    # Phase 3.3 Security & Authentication Tests
    # =========================================================================

    @patch("rbac_utils.get_user_permissions")
    def test_auth_valid_token_authenticated_request(self, mock_perms):
        """Phase 3.3: Verify request with valid Supabase token and active user succeeds."""
        mock_perms.return_value = {"view_recruitment"}
        self.mock_db.table.return_value = MockQueryBuilder(select_data=[], count=0)

        token = self.create_test_token("admin@parulchem.com")
        headers = {"Authorization": f"Bearer {token}"}
        res = self.client.get("/api/recruitment/leads", headers=headers)
        self.assertEqual(res.status_code, 200)

    def test_auth_missing_token_even_with_x_user_email_returns_401(self):
        """Phase 3.3: Verify request without Bearer token is rejected with 401, even with spoofed x-user-email."""
        spoofed_headers = {"x-user-email": "admin@parulchem.com"}
        res = self.client.get("/api/recruitment/leads", headers=spoofed_headers)
        self.assertEqual(res.status_code, 401)
        self.assertIn("Missing Bearer token", res.json()["detail"])

    def test_auth_invalid_malformed_token_returns_401(self):
        """Phase 3.3: Verify malformed/gibberish JWT token returns 401."""
        headers = {"Authorization": "Bearer not.a.valid.jwt.token"}
        res = self.client.get("/api/recruitment/leads", headers=headers)
        self.assertEqual(res.status_code, 401)
        self.assertIn("invalid authentication token", res.json()["detail"].lower())

    def test_auth_expired_token_returns_401(self):
        """Phase 3.3: Verify expired JWT token (exp in the past) returns 401."""
        expired_token = self.create_test_token("admin@parulchem.com", exp_offset=-300)
        headers = {"Authorization": f"Bearer {expired_token}"}
        res = self.client.get("/api/recruitment/leads", headers=headers)
        self.assertEqual(res.status_code, 401)
        self.assertIn("expired", res.json()["detail"].lower())

    def test_auth_forged_signature_token_returns_401(self):
        """Phase 3.3: Verify token signed with an invalid/forged secret returns 401."""
        forged_token = self.create_test_token("admin@parulchem.com", secret="forged-secret-key-attacker-guess-999")
        headers = {"Authorization": f"Bearer {forged_token}"}
        res = self.client.get("/api/recruitment/leads", headers=headers)
        self.assertEqual(res.status_code, 401)
        self.assertIn("invalid authentication token signature", res.json()["detail"].lower())

    def test_auth_empty_bearer_token_string_returns_401(self):
        """Verify request with empty Bearer token ('Authorization: Bearer ') returns 401 Missing Bearer token."""
        headers = {"Authorization": "Bearer "}
        res = self.client.get("/api/recruitment/leads", headers=headers)
        self.assertEqual(res.status_code, 401)
        self.assertIn("Missing Bearer token", res.json()["detail"])

    def test_auth_whitespace_only_bearer_token_returns_401(self):
        """Verify request with whitespace-only Bearer token returns 401."""
        headers = {"Authorization": "Bearer    "}
        res = self.client.get("/api/recruitment/leads", headers=headers)
        self.assertEqual(res.status_code, 401)
        self.assertIn("Missing Bearer token", res.json()["detail"])

    def test_auth_completely_empty_authorization_header_returns_401(self):
        """Verify request with empty Authorization header returns 401."""
        headers = {"Authorization": ""}
        res = self.client.get("/api/recruitment/leads", headers=headers)
        self.assertEqual(res.status_code, 401)
        self.assertIn("Missing Bearer token", res.json()["detail"])

    def test_auth_inactive_user_account_returns_403(self):
        """Phase 3.3: Verify inactive user (is_active=False in app_users) is rejected with 403."""
        inactive_email = "deactivated_user@parulchem.com"
        token = self.create_test_token(inactive_email)
        headers = {"Authorization": f"Bearer {token}"}

        # Mock app_users returning is_active=False
        self.app_user_override = [{"email": inactive_email, "role": "admin", "is_active": False}]

        res = self.client.get("/api/recruitment/leads", headers=headers)
        self.assertEqual(res.status_code, 403)
        self.assertIn("ACCOUNT_DEACTIVATED", res.json()["detail"])

    def test_auth_unregistered_user_not_in_app_users_returns_403(self):
        """Phase 3.3: Verify valid Supabase token for user not present in app_users returns 403."""
        unknown_email = "external_stranger@otherdomain.com"
        token = self.create_test_token(unknown_email)
        headers = {"Authorization": f"Bearer {token}"}

        # Mock app_users returning empty list (user does not exist in app_users)
        self.app_user_override = []

        res = self.client.get("/api/recruitment/leads", headers=headers)
        self.assertEqual(res.status_code, 403)
        self.assertIn("not found in registered app users", res.json()["detail"])

    @patch("rbac_utils.get_user_permissions")
    def test_auth_insufficient_permissions_hr_user_returns_403(self, mock_perms):
        """Phase 3.3: Verify hr_&_administration user without recruitment permissions returns 403."""
        hr_email = "hr_manager@parulchem.com"
        token = self.create_test_token(hr_email)
        headers = {"Authorization": f"Bearer {token}"}

        # Mock HR user with role hr_&_administration and other non-recruitment permissions
        self.app_user_override = [{"email": hr_email, "role": "hr_&_administration", "is_active": True}]
        mock_perms.return_value = {"view_all_sales", "view_reports"}

        res = self.client.get("/api/recruitment/leads", headers=headers)
        self.assertEqual(res.status_code, 403)
        self.assertIn("Missing permission: 'view_recruitment'", res.json()["detail"])

    @patch("rbac_utils.get_user_permissions")
    def test_auth_identity_derived_from_token_spoofed_header_ignored(self, mock_perms):
        """Phase 3.3: Verify caller sending valid staff token cannot spoof admin by sending x-user-email."""
        staff_email = "staff_member@parulchem.com"
        token = self.create_test_token(staff_email)

        # The caller sends their real staff token, but spoofs x-user-email as admin
        malicious_headers = {
            "Authorization": f"Bearer {token}",
            "x-user-email": "admin@parulchem.com",
        }

        self.app_user_override = [{"email": staff_email, "role": "staff", "is_active": True}]
        mock_perms.return_value = {"create_sale"}  # staff lacks view_recruitment

        res = self.client.get("/api/recruitment/leads", headers=malicious_headers)
        self.assertEqual(res.status_code, 403)

        # Verify get_user_permissions was called with staff_email, NOT admin@parulchem.com
        mock_perms.assert_called_with(staff_email, self.mock_db)

    @patch("rbac_utils.get_user_permissions")
    def test_auth_create_lead_derives_created_by_from_verified_token(self, mock_perms):
        """Phase 3.3: Verify created_by on new candidates comes strictly from verified token, ignoring x-user-email."""
        mock_perms.return_value = {"manage_recruitment"}
        cat_data = [{"category_id": 1, "category_name": "Sales Executive", "is_active": True}]
        lead_builder = MockQueryBuilder(insert_return=[{"lead_id": 1, "lead_code": "REC-000001"}])
        act_builder = MockQueryBuilder(insert_return=[{"activity_id": 1}])

        def table_router(table_name):
            if table_name == "recruitment_categories":
                return MockQueryBuilder(select_data=cat_data)
            elif table_name == "recruitment_leads":
                return lead_builder
            elif table_name == "recruitment_activities":
                return act_builder
            return MockQueryBuilder()

        self.mock_db.table.side_effect = table_router

        # Admin token, but client supplies spoofed x-user-email
        admin_token = self.create_test_token("admin@parulchem.com")
        headers = {
            "Authorization": f"Bearer {admin_token}",
            "x-user-email": "forged_victim@parulchem.com",
        }

        payload = {
            "candidate_name": "Test Candidate",
            "phone": "9876543210",
            "category_name": "Sales Executive",
        }

        res = self.client.post("/api/recruitment/leads", json=payload, headers=headers)
        self.assertEqual(res.status_code, 200)

        # Verify created_by was taken from verified token ('admin@parulchem.com'), NOT forged header
        inserted_lead = lead_builder.inserted_data
        self.assertEqual(inserted_lead["created_by"], "admin@parulchem.com")
        self.assertNotEqual(inserted_lead["created_by"], "forged_victim@parulchem.com")

    def test_legacy_endpoint_backward_compatibility(self):
        """Phase 3.3: Verify authenticate_request supports legacy endpoints with x-user-email when require_token=False."""
        from rbac_utils import authenticate_request

        # 1. Legacy call with x-user-email without token succeeds when require_token=False
        email = authenticate_request(
            authorization=None,
            user_email_header="legacy_user@parulchem.com",
            require_token=False,
        )
        self.assertEqual(email, "legacy_user@parulchem.com")

        # 2. Modern call with Bearer token works and ignores x-user-email
        valid_token = self.create_test_token("token_user@parulchem.com")
        email_with_token = authenticate_request(
            authorization=f"Bearer {valid_token}",
            user_email_header="different_header@parulchem.com",
            require_token=False,
        )
        self.assertEqual(email_with_token, "token_user@parulchem.com")

        # 3. Invalid Bearer token is rejected even on legacy endpoints
        with self.assertRaises(HTTPException) as ctx:
            authenticate_request(
                authorization="Bearer invalid.token.value",
                user_email_header="legacy_user@parulchem.com",
                require_token=False,
            )
        self.assertEqual(ctx.exception.status_code, 401)

        # 4. Missing both headers on legacy endpoint raises 401
        with self.assertRaises(HTTPException) as ctx:
            authenticate_request(
                authorization=None,
                user_email_header=None,
                require_token=False,
            )
        self.assertEqual(ctx.exception.status_code, 401)


class TestRecruitmentHrRbac(unittest.TestCase):
    """
    Dedicated RBAC verification test suite for the HR & Administration role (role_id = 15).
    Verifies that:
      1. HR users with view_recruitment and manage_recruitment can perform all recruitment operations.
      2. HR users with view_recruitment only can read but are forbidden from mutations (403).
      3. Unauthorized users (roles without recruitment permissions) receive 403 on all endpoints.
      4. HR access strictly isolates recruitment and does NOT grant unrelated Admin privileges.
      5. Deactivated HR accounts (is_active=False) remain blocked with 403.
      6. Token claims identity cannot be spoofed by x-user-email.
      7. Direct DB permission resolution works for role_id 15 via fast-path array and junction table fallback.
    """

    def setUp(self):
        self.app = FastAPI()
        self.app.include_router(router, prefix="/api/recruitment")

        self.mock_db = MagicMock()
        self.mock_db.table = SmartTableMock(self)
        self.app_user_override = None
        self.app.dependency_overrides[get_db] = lambda: self.mock_db
        self.client = TestClient(self.app)

        self.test_jwt_secret = "test-jwt-secret-key-at-least-32-chars-long-recruitment-test-123456"
        os.environ["SUPABASE_JWT_SECRET"] = self.test_jwt_secret
        clear_token_cache()
        clear_user_permission_cache()

        now = int(time.time())
        self.hr_email = "hr_manager@parulchem.com"
        self.hr_payload = {
            "sub": "user-uuid-hr-15",
            "email": self.hr_email,
            "aud": "authenticated",
            "exp": now + 3600,
            "iat": now,
        }
        self.hr_token = jwt.encode(self.hr_payload, self.test_jwt_secret, algorithm="HS256")
        self.hr_headers = {
            "Authorization": f"Bearer {self.hr_token}",
        }

    def tearDown(self):
        self.app.dependency_overrides.clear()
        clear_token_cache()
        clear_user_permission_cache()

    def create_test_token(self, email: str, secret: Optional[str] = None, exp_offset: int = 3600) -> str:
        sec = secret or self.test_jwt_secret
        now = int(time.time())
        payload = {
            "sub": f"uuid-{email}",
            "email": email,
            "aud": "authenticated",
            "exp": now + exp_offset,
            "iat": now,
        }
        return jwt.encode(payload, sec, algorithm="HS256")

    @patch("rbac_utils.get_user_permissions")
    def test_hr_user_with_recruitment_permissions_can_read_candidates_and_categories(self, mock_perms):
        """HR role (role_id=15) with view_recruitment can read leads, categories, follow-ups, and activities."""
        self.app_user_override = [{"email": self.hr_email, "role": "hr_&_administration", "is_active": True}]
        mock_perms.return_value = {"view_recruitment", "manage_recruitment"}

        leads_data = [{"lead_id": 1, "lead_code": "REC-000001", "candidate_name": "Applicant A", "status": "Lead Generated"}]
        cats_data = [{"category_id": 1, "name": "Sales Executive", "category_name": "Sales Executive", "is_active": True}]
        acts_data = [{"activity_id": 1, "lead_id": 1, "activity_type": "Creation", "summary": "Lead created"}]

        def table_router(table_name):
            if table_name == "recruitment_leads":
                return MockQueryBuilder(select_data=leads_data, count=1)
            elif table_name == "recruitment_categories":
                return MockQueryBuilder(select_data=cats_data)
            elif table_name == "recruitment_activities":
                return MockQueryBuilder(select_data=acts_data)
            return MockQueryBuilder()

        self.mock_db.table.side_effect = table_router

        # 1. Read leads
        res_leads = self.client.get("/api/recruitment/leads", headers=self.hr_headers)
        self.assertEqual(res_leads.status_code, 200)
        self.assertEqual(res_leads.json()["total"], 1)

        # 2. Read categories
        res_cats = self.client.get("/api/recruitment/categories", headers=self.hr_headers)
        self.assertEqual(res_cats.status_code, 200)
        self.assertGreaterEqual(len(res_cats.json()), 1)

        # 3. Read follow-ups
        res_fu = self.client.get("/api/recruitment/leads/follow-ups", headers=self.hr_headers)
        self.assertEqual(res_fu.status_code, 200)

        # 4. Read single lead
        res_lead = self.client.get("/api/recruitment/leads/1", headers=self.hr_headers)
        self.assertEqual(res_lead.status_code, 200)

        # 5. Read activities
        res_acts = self.client.get("/api/recruitment/leads/1/activities", headers=self.hr_headers)
        self.assertEqual(res_acts.status_code, 200)
        self.assertEqual(len(res_acts.json()["activities"]), 1)

    @patch("rbac_utils.get_user_permissions")
    def test_hr_user_with_recruitment_permissions_can_create_candidate(self, mock_perms):
        """HR role (role_id=15) with manage_recruitment can create candidates with created_by set to HR user."""
        self.app_user_override = [{"email": self.hr_email, "role": "hr_&_administration", "is_active": True}]
        mock_perms.return_value = {"manage_recruitment"}

        cat_data = [{"category_id": 1, "category_name": "Sales Executive", "is_active": True}]
        lead_builder = MockQueryBuilder(insert_return=[{"lead_id": 100, "lead_code": "REC-000100"}])
        act_builder = MockQueryBuilder(insert_return=[{"activity_id": 1}])

        def table_router(table_name):
            if table_name == "recruitment_categories":
                return MockQueryBuilder(select_data=cat_data)
            elif table_name == "recruitment_leads":
                return lead_builder
            elif table_name == "recruitment_activities":
                return act_builder
            return MockQueryBuilder()

        self.mock_db.table.side_effect = table_router

        create_payload = {
            "candidate_name": "New Candidate",
            "phone": "9876543210",
            "category_name": "Sales Executive",
        }
        res_create = self.client.post("/api/recruitment/leads", json=create_payload, headers=self.hr_headers)
        self.assertEqual(res_create.status_code, 200)
        self.assertEqual(lead_builder.inserted_data["created_by"], self.hr_email)

    @patch("rbac_utils.get_user_permissions")
    def test_hr_user_with_recruitment_permissions_can_mutate_candidate_status_and_activity(self, mock_perms):
        """HR role (role_id=15) with manage_recruitment can change status, record activities, and patch candidate."""
        self.app_user_override = [{"email": self.hr_email, "role": "hr_&_administration", "is_active": True}]
        mock_perms.return_value = {"manage_recruitment"}

        existing_lead = {
            "lead_id": 1,
            "lead_code": "REC-000001",
            "candidate_name": "Candidate A",
            "phone": "9876543210",
            "status": "Lead Generated",
            "follow_up_date": None,
            "notes": None,
            "is_archived": False,
        }
        lead_builder = MockQueryBuilder(select_data=[existing_lead], update_return=[existing_lead])
        act_builder = MockQueryBuilder(insert_return=[{"activity_id": 10}])

        def table_router(table_name):
            if table_name == "recruitment_leads":
                return lead_builder
            elif table_name == "recruitment_activities":
                return act_builder
            return MockQueryBuilder()

        self.mock_db.table.side_effect = table_router

        # 1. Change status
        status_payload = {
            "status": "Shortlisted",
            "summary": "Passed initial HR telephone screening",
        }
        res_status = self.client.post("/api/recruitment/leads/1/status", json=status_payload, headers=self.hr_headers)
        self.assertEqual(res_status.status_code, 200)
        self.assertEqual(act_builder.inserted_data["logged_by"], self.hr_email)
        self.assertEqual(act_builder.inserted_data["activity_type"], "Status Change")

        # 2. Record note/activity
        act_payload = {
            "activity_type": "Call",
            "summary": "HR phone interview completed",
            "outcome": "Positive impression, invited to face-to-face round",
        }
        res_act = self.client.post("/api/recruitment/leads/1/activities", json=act_payload, headers=self.hr_headers)
        self.assertEqual(res_act.status_code, 201)
        self.assertEqual(act_builder.inserted_data["logged_by"], self.hr_email)

        # 3. Patch candidate
        patch_payload = {
            "notes": "Verified candidate background and experience certificates",
        }
        res_patch = self.client.patch("/api/recruitment/leads/1", json=patch_payload, headers=self.hr_headers)
        self.assertEqual(res_patch.status_code, 200)

    @patch("rbac_utils.get_user_permissions")
    def test_hr_user_with_view_only_denied_mutations_with_403(self, mock_perms):
        """HR user granted ONLY view_recruitment can read pipeline but is rejected with 403 on create/edit/status."""
        self.app_user_override = [{"email": self.hr_email, "role": "hr_&_administration", "is_active": True}]
        # view_recruitment only (no manage_recruitment)
        mock_perms.return_value = {"view_recruitment"}

        leads_data = [{"lead_id": 1, "lead_code": "REC-000001", "candidate_name": "Applicant A"}]
        self.mock_db.table.side_effect = lambda t: MockQueryBuilder(select_data=leads_data, count=1)

        # GET succeeds
        res_get = self.client.get("/api/recruitment/leads", headers=self.hr_headers)
        self.assertEqual(res_get.status_code, 200)

        # POST create fails with 403
        res_post = self.client.post(
            "/api/recruitment/leads",
            json={"candidate_name": "Test", "phone": "9876543210"},
            headers=self.hr_headers,
        )
        self.assertEqual(res_post.status_code, 403)
        self.assertIn("Missing permission: 'manage_recruitment'", res_post.json()["detail"])

        # POST status change fails with 403
        res_status = self.client.post(
            "/api/recruitment/leads/1/status",
            json={"status": "Shortlisted"},
            headers=self.hr_headers,
        )
        self.assertEqual(res_status.status_code, 403)
        self.assertIn("Missing permission: 'manage_recruitment'", res_status.json()["detail"])

        # POST activity fails with 403
        res_act = self.client.post(
            "/api/recruitment/leads/1/activities",
            json={"activity_type": "Note", "summary": "Trying to add note"},
            headers=self.hr_headers,
        )
        self.assertEqual(res_act.status_code, 403)
        self.assertIn("Missing permission: 'manage_recruitment'", res_act.json()["detail"])

        # PATCH fails with 403
        res_patch = self.client.patch(
            "/api/recruitment/leads/1",
            json={"notes": "Unauthorized edit"},
            headers=self.hr_headers,
        )
        self.assertEqual(res_patch.status_code, 403)
        self.assertIn("Missing permission: 'manage_recruitment'", res_patch.json()["detail"])

    @patch("rbac_utils.get_user_permissions")
    def test_hr_role_does_not_grant_unrelated_admin_privileges(self, mock_perms):
        """HR recruitment permissions do NOT grant unrelated system admin privileges (e.g. manage_roles, manage_users)."""
        from rbac_utils import verify_admin_role

        self.app_user_override = [{"email": self.hr_email, "role": "hr_&_administration", "is_active": True}]
        # HR has recruitment permissions, but lacks manage_roles / manage_users
        mock_perms.return_value = {"view_recruitment", "manage_recruitment"}

        checker = verify_admin_role(require_token=True)
        with self.assertRaises(HTTPException) as ctx:
            checker(
                authorization=f"Bearer {self.hr_token}",
                user_email=None,
                db=self.mock_db,
            )
        self.assertEqual(ctx.exception.status_code, 403)
        self.assertIn("Admin privileges required", ctx.exception.detail)

    @patch("rbac_utils.get_user_permissions")
    def test_unauthorized_staff_roles_denied_all_recruitment_endpoints(self, mock_perms):
        """Staff roles without recruitment permissions (telecaller, sales_manager) receive 403 on all endpoints."""
        staff_email = "telecaller@parulchem.com"
        staff_token = self.create_test_token(staff_email)
        staff_headers = {"Authorization": f"Bearer {staff_token}"}

        self.app_user_override = [{"email": staff_email, "role": "telecaller", "is_active": True}]
        mock_perms.return_value = {"view_calling_list", "create_sale"}

        # Read denied
        res_get = self.client.get("/api/recruitment/leads", headers=staff_headers)
        self.assertEqual(res_get.status_code, 403)
        self.assertIn("Missing permission: 'view_recruitment'", res_get.json()["detail"])

        # Create denied
        res_post = self.client.post(
            "/api/recruitment/leads",
            json={"candidate_name": "Test", "phone": "9876543210"},
            headers=staff_headers,
        )
        self.assertEqual(res_post.status_code, 403)
        self.assertIn("Missing permission: 'manage_recruitment'", res_post.json()["detail"])

    def test_deactivated_hr_user_denied_with_403(self):
        """Even with a valid signed token, deactivated HR users (is_active=False) are rejected with 403."""
        self.app_user_override = [{"email": self.hr_email, "role": "hr_&_administration", "is_active": False}]

        res = self.client.get("/api/recruitment/leads", headers=self.hr_headers)
        self.assertEqual(res.status_code, 403)
        self.assertIn("ACCOUNT_DEACTIVATED", res.json()["detail"])

    def test_hr_role_15_database_permission_resolution_fastpath_and_fallback(self):
        """Verify get_user_permissions correctly queries role_id=15 via fast-path array and junction table fallback."""
        from rbac_utils import get_user_permissions

        # Scenario 1: Fast-path (roles.permission_keys text array populated)
        db_fast = MagicMock()
        db_fast.table.side_effect = lambda t: {
            "app_users": MockQueryBuilder(select_data=[{"role": "hr_&_administration", "is_active": True}]),
            "roles": MockQueryBuilder(select_data=[{"role_id": 15, "permission_keys": ["view_recruitment", "manage_recruitment", "view_reports"]}]),
        }[t]

        clear_user_permission_cache()
        perms_fast = get_user_permissions(self.hr_email, db_fast)
        self.assertIn("view_recruitment", perms_fast)
        self.assertIn("manage_recruitment", perms_fast)
        self.assertIn("view_reports", perms_fast)

        # Scenario 2: Junction table fallback (roles.permission_keys is empty/null, reads role_permissions + permissions)
        clear_user_permission_cache()
        db_fallback = MagicMock()
        db_fallback.table.side_effect = lambda t: {
            "app_users": MockQueryBuilder(select_data=[{"role": "hr_&_administration", "is_active": True}]),
            "roles": MockQueryBuilder(select_data=[{"role_id": 15, "permission_keys": None}]),
            "role_permissions": MockQueryBuilder(select_data=[{"permission_id": 76}, {"permission_id": 77}]),
            "permissions": MockQueryBuilder(select_data=[{"permission_key": "view_recruitment"}, {"permission_key": "manage_recruitment"}]),
        }[t]

        perms_fallback = get_user_permissions(self.hr_email, db_fallback)
        self.assertEqual(perms_fallback, {"view_recruitment", "manage_recruitment"})


class TestRecruitmentCategoryManagement(unittest.TestCase):
    """Test recruitment category management endpoints, permissions, atomicity, and safety."""

    JWT_SECRET = "test-category-jwt-secret-key-at-least-32-chars"

    def setUp(self):
        clear_token_cache()
        clear_user_permission_cache()
        self.env_patcher = patch.dict(os.environ, {"SUPABASE_JWT_SECRET": self.JWT_SECRET})
        self.env_patcher.start()

        self.app = FastAPI()
        self.app.include_router(router, prefix="/api/recruitment")
        self.mock_db = MagicMock()
        self.categories = [
            {
                "category_id": 1,
                "name": "Sales Executive",
                "description": "Field sales roles",
                "is_active": True,
                "created_at": "2026-01-01T00:00:00Z",
                "updated_at": "2026-01-01T00:00:00Z",
            },
            {
                "category_id": 2,
                "name": "Telecaller",
                "description": None,
                "is_active": False,
                "created_at": "2026-01-01T00:00:00Z",
                "updated_at": "2026-01-01T00:00:00Z",
            },
        ]
        self.app_user_rows = [{"email": "hr@parulchem.com", "role": "hr_&_administration", "is_active": True}]

        def table_router(table_name):
            if table_name == "app_users":
                return MockQueryBuilder(select_data=self.app_user_rows)
            if table_name == "recruitment_categories":
                return MockQueryBuilder(select_data=list(self.categories))
            if table_name == "recruitment_leads":
                return MockQueryBuilder(select_data=[{"lead_id": 10}], count=3)
            return MockQueryBuilder(select_data=[])

        self.mock_db.table.side_effect = table_router
        self.app.dependency_overrides[get_db] = lambda: self.mock_db
        self.client = TestClient(self.app)
        self.headers = {"Authorization": f"Bearer {self._make_token('hr@parulchem.com')}"}

    def tearDown(self):
        self.env_patcher.stop()
        clear_token_cache()
        clear_user_permission_cache()

    def _make_token(self, email: str) -> str:
        now = int(time.time())
        return jwt.encode(
            {"sub": f"uid-{email}", "email": email, "aud": "authenticated", "exp": now + 3600},
            self.JWT_SECRET,
            algorithm="HS256",
        )

    @staticmethod
    def _make_http_error(status_code: int, code: str, message: str):
        import requests
        resp = MagicMock()
        resp.status_code = status_code
        resp.json.return_value = {"code": code, "message": message}
        resp.text = message
        return requests.HTTPError(message, response=resp)

    def test_permission_requires_bearer_token(self):
        from rbac_utils import RECRUITMENT_PERMISSIONS
        self.assertIn("manage_recruitment_categories", RECRUITMENT_PERMISSIONS)

        # Missing Bearer token (even with x-user-email header) -> 401
        spoof_headers = {"x-user-email": "admin@parulchem.com"}
        self.assertEqual(
            self.client.post("/api/recruitment/categories", json={"name": "New"}, headers=spoof_headers).status_code,
            401,
        )
        self.assertEqual(
            self.client.patch("/api/recruitment/categories/1", json={"name": "Renamed"}, headers=spoof_headers).status_code,
            401,
        )
        self.assertEqual(
            self.client.delete("/api/recruitment/categories/1", headers=spoof_headers).status_code,
            401,
        )

    @patch("rbac_utils.get_user_permissions")
    def test_category_management_is_permission_based_not_role_based(self, mock_perms):
        # HR without manage_recruitment_categories -> 403
        mock_perms.return_value = {"view_recruitment", "manage_recruitment"}
        self.assertEqual(
            self.client.post("/api/recruitment/categories", json={"name": "Ops"}, headers=self.headers).status_code,
            403,
        )
        self.assertEqual(
            self.client.patch("/api/recruitment/categories/1", json={"name": "Ops"}, headers=self.headers).status_code,
            403,
        )
        self.assertEqual(
            self.client.delete("/api/recruitment/categories/1", headers=self.headers).status_code,
            403,
        )

        # Custom role WITH manage_recruitment_categories -> allowed (no hardcoded role check)
        custom_email = "custom@parulchem.com"
        self.app_user_rows = [{"email": custom_email, "role": "custom_coordinator", "is_active": True}]
        mock_perms.return_value = {"manage_recruitment_categories"}
        custom_headers = {"Authorization": f"Bearer {self._make_token(custom_email)}"}

        res = self.client.post(
            "/api/recruitment/categories",
            json={"name": "Plant Operator"},
            headers=custom_headers,
        )
        self.assertEqual(res.status_code, 201)
        self.assertEqual(res.json()["name"], "Plant Operator")
        self.assertEqual(res.json()["category_name"], "Plant Operator")

    @patch("routers.recruitment.get_user_permissions")
    @patch("rbac_utils.get_user_permissions")
    def test_get_categories_default_active_and_restricted_flags(self, mock_rbac_perms, mock_route_perms):
        # Normal user with only view_recruitment can fetch active categories
        mock_rbac_perms.return_value = {"view_recruitment"}
        mock_route_perms.return_value = {"view_recruitment"}

        def table_active_only(table_name):
            if table_name == "app_users":
                return MockQueryBuilder(select_data=self.app_user_rows)
            if table_name == "recruitment_categories":
                qb = MagicMock()
                qb.select.return_value = qb
                qb.eq.side_effect = lambda col, val: qb
                qb.order.return_value = qb
                active_rows = [c for c in self.categories if c["is_active"]]
                qb.execute.return_value = MagicMock(data=active_rows)
                return qb
            return MockQueryBuilder(select_data=[])

        self.mock_db.table.side_effect = table_active_only
        res = self.client.get("/api/recruitment/categories", headers=self.headers)
        self.assertEqual(res.status_code, 200)
        self.assertEqual(len(res.json()), 1)
        self.assertEqual(res.json()[0]["name"], "Sales Executive")

        # Normal user requesting include_inactive or include_counts -> 403
        self.assertEqual(
            self.client.get("/api/recruitment/categories?include_inactive=true", headers=self.headers).status_code,
            403,
        )
        self.assertEqual(
            self.client.get("/api/recruitment/categories?include_counts=true", headers=self.headers).status_code,
            403,
        )

        # Category manager can request include_inactive and include_counts
        mock_rbac_perms.return_value = {"view_recruitment", "manage_recruitment_categories"}
        mock_route_perms.return_value = {"view_recruitment", "manage_recruitment_categories"}

        def table_with_counts(table_name):
            if table_name == "app_users":
                return MockQueryBuilder(select_data=self.app_user_rows)
            if table_name == "recruitment_categories":
                return MockQueryBuilder(select_data=list(self.categories))
            if table_name == "recruitment_leads":
                return MockQueryBuilder(select_data=[{"lead_id": 1}], count=4)
            return MockQueryBuilder(select_data=[])

        self.mock_db.table.side_effect = table_with_counts
        res_mgr = self.client.get(
            "/api/recruitment/categories?include_inactive=true&include_counts=true",
            headers=self.headers,
        )
        self.assertEqual(res_mgr.status_code, 200)
        self.assertEqual(len(res_mgr.json()), 2)
        self.assertEqual(res_mgr.json()[0]["candidate_count"], 4)

    @patch("rbac_utils.get_user_permissions")
    def test_create_category_validation_and_duplicate_checks(self, mock_perms):
        mock_perms.return_value = {"manage_recruitment_categories"}

        # Empty / whitespace name -> 422
        for bad in ["", "   ", "\t\n"]:
            with self.subTest(name=bad):
                res = self.client.post("/api/recruitment/categories", json={"name": bad}, headers=self.headers)
                self.assertEqual(res.status_code, 422)

        # Case-insensitive & whitespace duplicate -> 409
        for dup in ["sales executive", "  SALES EXECUTIVE  ", "Telecaller"]:
            with self.subTest(name=dup):
                res = self.client.post("/api/recruitment/categories", json={"name": dup}, headers=self.headers)
                self.assertEqual(res.status_code, 409)

        # Valid trimmed creation -> 201
        res_ok = self.client.post(
            "/api/recruitment/categories",
            json={"name": "  Quality Analyst  ", "description": "  Lab QC  "},
            headers=self.headers,
        )
        self.assertEqual(res_ok.status_code, 201)
        self.assertEqual(res_ok.json()["name"], "Quality Analyst")
        self.assertEqual(res_ok.json()["description"], "Lab QC")

        # Wildcard name '%' does NOT falsely match existing categories
        res_pct = self.client.post("/api/recruitment/categories", json={"name": "%"}, headers=self.headers)
        self.assertEqual(res_pct.status_code, 201)

        # DB unique constraint violation (race condition) -> 409
        err_qb = MockQueryBuilder(select_data=list(self.categories))
        def fail_insert(*args, **kwargs):
            raise self._make_http_error(409, "23505", "duplicate key value violates unique constraint")
        err_qb.insert = fail_insert
        self.mock_db.table.side_effect = lambda t: (
            MockQueryBuilder(select_data=self.app_user_rows) if t == "app_users" else err_qb
        )
        res_race = self.client.post(
            "/api/recruitment/categories",
            json={"name": "Accounts"},
            headers=self.headers,
        )
        self.assertEqual(res_race.status_code, 409)

    @patch("rbac_utils.get_user_permissions")
    def test_rename_category_atomic_rpc_and_errors(self, mock_perms):
        mock_perms.return_value = {"manage_recruitment_categories"}

        # Empty payload -> 422
        self.assertEqual(
            self.client.patch("/api/recruitment/categories/1", json={}, headers=self.headers).status_code,
            422,
        )
        # Blank name -> 422
        self.assertEqual(
            self.client.patch("/api/recruitment/categories/1", json={"name": "   "}, headers=self.headers).status_code,
            422,
        )
        # Duplicate different category (case-insensitive) -> 409
        self.assertEqual(
            self.client.patch("/api/recruitment/categories/1", json={"name": "  telecaller "}, headers=self.headers).status_code,
            409,
        )

        # Valid rename calls atomic RPC rename_recruitment_category
        self.mock_db.rpc.return_value = {
            "category_id": 1,
            "name": "Field Sales Executive",
            "category_name": "Field Sales Executive",
            "description": "Updated",
            "is_active": True,
            "updated_leads_count": 12,
        }
        res_ok = self.client.patch(
            "/api/recruitment/categories/1",
            json={"name": "  Field Sales Executive  ", "description": "  Updated  "},
            headers=self.headers,
        )
        self.assertEqual(res_ok.status_code, 200)
        self.assertEqual(res_ok.json()["category_id"], 1)
        self.assertEqual(res_ok.json()["name"], "Field Sales Executive")
        self.assertEqual(res_ok.json()["updated_leads_count"], 12)
        self.mock_db.rpc.assert_called_with(
            "rename_recruitment_category",
            {
                "p_category_id": 1,
                "p_new_name": "Field Sales Executive",
                "p_description": "Updated",
                "p_update_description": True,
            },
        )

        # Recasing same category name excludes self and invokes RPC
        res_recase = self.client.patch(
            "/api/recruitment/categories/1",
            json={"name": "SALES EXECUTIVE"},
            headers=self.headers,
        )
        self.assertEqual(res_recase.status_code, 200)

        # RPC errors: not found (P0002 -> 404), duplicate (23505 -> 409), missing RPC (PGRST202 -> 503)
        self.mock_db.rpc.side_effect = self._make_http_error(404, "P0002", "not found")
        self.assertEqual(
            self.client.patch("/api/recruitment/categories/999", json={"name": "UniqueName"}, headers=self.headers).status_code,
            404,
        )
        self.mock_db.rpc.side_effect = self._make_http_error(409, "23505", "duplicate")
        self.assertEqual(
            self.client.patch("/api/recruitment/categories/1", json={"name": "UniqueName2"}, headers=self.headers).status_code,
            409,
        )
        self.mock_db.rpc.side_effect = self._make_http_error(404, "PGRST202", "function not found")
        self.assertEqual(
            self.client.patch("/api/recruitment/categories/1", json={"name": "UniqueName3"}, headers=self.headers).status_code,
            503,
        )

        # Description-only update succeeds without RPC
        self.mock_db.rpc.reset_mock()
        self.mock_db.rpc.side_effect = None
        res_desc = self.client.patch(
            "/api/recruitment/categories/1",
            json={"description": "New description"},
            headers=self.headers,
        )
        self.assertEqual(res_desc.status_code, 200)
        self.mock_db.rpc.assert_not_called()

    @patch("rbac_utils.get_user_permissions")
    def test_delete_category_atomic_safety(self, mock_perms):
        mock_perms.return_value = {"manage_recruitment_categories"}

        # Safe deletion when 0 candidates assigned -> 200
        self.mock_db.rpc.return_value = {
            "deleted": True,
            "category_id": 2,
            "name": "Telecaller",
        }
        res_ok = self.client.delete("/api/recruitment/categories/2", headers=self.headers)
        self.assertEqual(res_ok.status_code, 200)
        self.assertTrue(res_ok.json()["deleted"])
        self.mock_db.rpc.assert_called_with("delete_recruitment_category", {"p_category_id": 2})

        # Blocked when candidates are assigned (23503 -> 409)
        self.mock_db.rpc.side_effect = self._make_http_error(
            409,
            "23503",
            'Cannot delete category "Sales Executive" because 3 candidate(s) are assigned to it. Reassign those candidates to another category first.',
        )
        res_blocked = self.client.delete("/api/recruitment/categories/1", headers=self.headers)
        self.assertEqual(res_blocked.status_code, 409)
        self.assertIn("Reassign those candidates", res_blocked.json()["detail"])

        # Missing category (P0002 -> 404)
        self.mock_db.rpc.side_effect = self._make_http_error(404, "P0002", "not found")
        self.assertEqual(
            self.client.delete("/api/recruitment/categories/999", headers=self.headers).status_code,
            404,
        )

        # Missing RPC (migration not yet applied, PGRST202 -> 503)
        self.mock_db.rpc.side_effect = self._make_http_error(404, "PGRST202", "function not found")
        self.assertEqual(
            self.client.delete("/api/recruitment/categories/2", headers=self.headers).status_code,
            503,
        )


class TestRecruitmentLeadPermanentDelete(unittest.TestCase):
    """Test DELETE /api/recruitment/leads/{lead_id} permission enforcement and RPC mapping."""

    JWT_SECRET = "test-lead-delete-jwt-secret-key-at-least-32-chars"

    def setUp(self):
        clear_token_cache()
        clear_user_permission_cache()
        self.env_patcher = patch.dict(os.environ, {"SUPABASE_JWT_SECRET": self.JWT_SECRET})
        self.env_patcher.start()

        self.app = FastAPI()
        self.app.include_router(router, prefix="/api/recruitment")
        self.mock_db = MagicMock()
        self.app_user_rows = [{"email": "hr@parulchem.com", "role": "hr_&_administration", "is_active": True}]
        self.mock_db.table.side_effect = lambda t: (
            MockQueryBuilder(select_data=self.app_user_rows) if t == "app_users" else MockQueryBuilder()
        )
        self.app.dependency_overrides[get_db] = lambda: self.mock_db
        self.client = TestClient(self.app)
        self.headers = {"Authorization": f"Bearer {self._make_token('hr@parulchem.com')}"}

    def tearDown(self):
        self.env_patcher.stop()
        clear_token_cache()
        clear_user_permission_cache()

    def _make_token(self, email: str) -> str:
        now = int(time.time())
        return jwt.encode(
            {"sub": f"uid-{email}", "email": email, "aud": "authenticated", "exp": now + 3600},
            self.JWT_SECRET,
            algorithm="HS256",
        )

    @staticmethod
    def _make_http_error(status_code: int, code: str, message: str):
        import requests
        resp = MagicMock()
        resp.status_code = status_code
        resp.json.return_value = {"code": code, "message": message}
        resp.text = message
        return requests.HTTPError(message, response=resp)

    def test_delete_lead_requires_bearer_token(self):
        res = self.client.delete(
            "/api/recruitment/leads/1",
            headers={"x-user-email": "admin@parulchem.com"},
        )
        self.assertEqual(res.status_code, 401)
        self.mock_db.rpc.assert_not_called()

    @patch("rbac_utils.get_user_permissions")
    def test_delete_lead_requires_manage_recruitment_permission(self, mock_perms):
        # view_recruitment alone -> 403
        mock_perms.return_value = {"view_recruitment", "manage_recruitment_categories"}
        res = self.client.delete("/api/recruitment/leads/1", headers=self.headers)
        self.assertEqual(res.status_code, 403)
        self.assertIn("manage_recruitment", res.json()["detail"])
        self.mock_db.rpc.assert_not_called()

    @patch("rbac_utils.get_user_permissions")
    def test_delete_lead_atomic_rpc_and_error_mapping(self, mock_perms):
        mock_perms.return_value = {"manage_recruitment"}

        # Success
        self.mock_db.rpc.return_value = {
            "deleted": True,
            "lead_id": 12,
            "lead_code": "REC-0012",
            "candidate_name": "Test Candidate",
            "deleted_activities_count": 3,
        }
        res_ok = self.client.delete("/api/recruitment/leads/12", headers=self.headers)
        self.assertEqual(res_ok.status_code, 200)
        body = res_ok.json()
        self.assertTrue(body["deleted"])
        self.assertEqual(body["lead_id"], 12)
        self.assertEqual(body["lead_code"], "REC-0012")
        self.assertEqual(body["deleted_activities_count"], 3)
        self.mock_db.rpc.assert_called_with("delete_recruitment_lead", {"p_lead_id": 12})

        # Not found (P0002 -> 404)
        self.mock_db.rpc.side_effect = self._make_http_error(404, "P0002", "not found")
        self.assertEqual(
            self.client.delete("/api/recruitment/leads/999", headers=self.headers).status_code,
            404,
        )

        # FK conflict (23503 -> 409)
        self.mock_db.rpc.side_effect = self._make_http_error(409, "23503", "fk conflict")
        self.assertEqual(
            self.client.delete("/api/recruitment/leads/12", headers=self.headers).status_code,
            409,
        )

        # Missing RPC (migration not yet applied, PGRST202 -> 503)
        self.mock_db.rpc.side_effect = self._make_http_error(404, "PGRST202", "function not found")
        self.assertEqual(
            self.client.delete("/api/recruitment/leads/12", headers=self.headers).status_code,
            503,
        )


class TestRecruitmentQualificationManagement(unittest.TestCase):
    """Test recruitment qualification CRUD, permissions, duplicates, rename/delete RPCs."""

    JWT_SECRET = "test-qualif-jwt-secret-key-at-least-32-chars"

    def setUp(self):
        clear_token_cache()
        clear_user_permission_cache()
        self.env_patcher = patch.dict(os.environ, {"SUPABASE_JWT_SECRET": self.JWT_SECRET})
        self.env_patcher.start()

        self.app = FastAPI()
        self.app.include_router(router, prefix="/api/recruitment")
        self.mock_db = MagicMock()
        self.qualifications = [
            {
                "qualification_id": 1,
                "name": "B.Sc Chemistry",
                "description": "Chemistry degree",
                "is_active": True,
                "created_at": "2026-01-01T00:00:00Z",
                "updated_at": "2026-01-01T00:00:00Z",
            },
            {
                "qualification_id": 2,
                "name": "BBA",
                "description": None,
                "is_active": False,
                "created_at": "2026-01-01T00:00:00Z",
                "updated_at": "2026-01-01T00:00:00Z",
            },
        ]
        self.app_user_rows = [{"email": "hr@parulchem.com", "role": "hr_&_administration", "is_active": True}]

        def table_router(table_name):
            if table_name == "app_users":
                return MockQueryBuilder(select_data=self.app_user_rows)
            if table_name == "recruitment_qualifications":
                return MockQueryBuilder(select_data=list(self.qualifications))
            if table_name == "recruitment_leads":
                qb = MockQueryBuilder(select_data=[
                    {"highest_qualification": "b.sc chemistry"},
                    {"highest_qualification": " B.Sc Chemistry "},
                    {"highest_qualification": "BBA"},
                ])
                qb.execute_all = qb.execute
                return qb
            return MockQueryBuilder(select_data=[])

        self.mock_db.table.side_effect = table_router
        self.app.dependency_overrides[get_db] = lambda: self.mock_db
        self.client = TestClient(self.app)
        self.headers = {"Authorization": f"Bearer {self._make_token('hr@parulchem.com')}"}

    def tearDown(self):
        self.env_patcher.stop()
        clear_token_cache()
        clear_user_permission_cache()

    def _make_token(self, email: str) -> str:
        now = int(time.time())
        return jwt.encode(
            {"sub": f"uid-{email}", "email": email, "aud": "authenticated", "exp": now + 3600},
            self.JWT_SECRET,
            algorithm="HS256",
        )

    @staticmethod
    def _make_http_error(status_code: int, code: str, message: str):
        import requests
        resp = MagicMock()
        resp.status_code = status_code
        resp.json.return_value = {"code": code, "message": message}
        resp.text = message
        return requests.HTTPError(message, response=resp)

    def test_qualification_permission_requires_bearer_token(self):
        from rbac_utils import RECRUITMENT_PERMISSIONS
        self.assertIn("manage_recruitment_qualifications", RECRUITMENT_PERMISSIONS)
        spoof = {"x-user-email": "admin@parulchem.com"}
        self.assertEqual(self.client.get("/api/recruitment/qualifications", headers=spoof).status_code, 401)
        self.assertEqual(self.client.post("/api/recruitment/qualifications", json={"name": "PhD"}, headers=spoof).status_code, 401)
        self.assertEqual(self.client.patch("/api/recruitment/qualifications/1", json={"name": "PhD"}, headers=spoof).status_code, 401)
        self.assertEqual(self.client.delete("/api/recruitment/qualifications/1", headers=spoof).status_code, 401)

    @patch("routers.recruitment.get_user_permissions")
    @patch("rbac_utils.get_user_permissions")
    def test_get_qualifications_permissions_and_counts(self, mock_rbac_perms, mock_route_perms):
        # Normal user with view_recruitment only gets active list; restricted flags return 403
        mock_rbac_perms.return_value = {"view_recruitment", "manage_recruitment_categories"}
        mock_route_perms.return_value = {"view_recruitment", "manage_recruitment_categories"}
        def active_only(table_name):
            if table_name == "app_users":
                return MockQueryBuilder(select_data=self.app_user_rows)
            if table_name == "recruitment_qualifications":
                return MockQueryBuilder(select_data=[q for q in self.qualifications if q["is_active"]])
            return MockQueryBuilder()
        self.mock_db.table.side_effect = active_only
        res = self.client.get("/api/recruitment/qualifications", headers=self.headers)
        self.assertEqual(res.status_code, 200)
        self.assertEqual(len(res.json()), 1)
        self.assertEqual(
            self.client.get("/api/recruitment/qualifications?include_inactive=true", headers=self.headers).status_code,
            403,
        )
        self.assertEqual(
            self.client.get("/api/recruitment/qualifications?include_counts=true", headers=self.headers).status_code,
            403,
        )

        # User with view_recruitment + manage_recruitment_qualifications gets counts (case-insensitive trimmed)
        mock_rbac_perms.return_value = {"view_recruitment", "manage_recruitment_qualifications"}
        mock_route_perms.return_value = {"view_recruitment", "manage_recruitment_qualifications"}
        def full_router(table_name):
            if table_name == "app_users":
                return MockQueryBuilder(select_data=self.app_user_rows)
            if table_name == "recruitment_qualifications":
                return MockQueryBuilder(select_data=list(self.qualifications))
            if table_name == "recruitment_leads":
                qb = MockQueryBuilder(select_data=[
                    {"highest_qualification": "b.sc chemistry"},
                    {"highest_qualification": " B.Sc Chemistry "},
                    {"highest_qualification": "BBA"},
                ])
                qb.execute_all = qb.execute
                return qb
            return MockQueryBuilder()
        self.mock_db.table.side_effect = full_router
        res_mgr = self.client.get(
            "/api/recruitment/qualifications?include_inactive=true&include_counts=true",
            headers=self.headers,
        )
        self.assertEqual(res_mgr.status_code, 200)
        counts = {item["name"]: item["candidate_count"] for item in res_mgr.json()}
        self.assertEqual(counts["B.Sc Chemistry"], 2)
        self.assertEqual(counts["BBA"], 1)

    @patch("rbac_utils.get_user_permissions")
    def test_developer_without_view_recruitment_strictly_enforced(self, mock_perms):
        dev_email = "dev@parulchem.com"
        self.app_user_rows = [{"email": dev_email, "role": "developer", "is_active": True}]
        mock_perms.return_value = {"manage_recruitment_qualifications"}
        dev_headers = {"Authorization": f"Bearer {self._make_token(dev_email)}"}

        # GET /qualifications requires view_recruitment -> 403 (no role bypass)
        self.assertEqual(self.client.get("/api/recruitment/qualifications", headers=dev_headers).status_code, 403)
        # POST /qualifications requires manage_recruitment_qualifications -> 201
        res_post = self.client.post("/api/recruitment/qualifications", json={"name": "M.Com"}, headers=dev_headers)
        self.assertEqual(res_post.status_code, 201)

    @patch("rbac_utils.get_user_permissions")
    def test_create_qualification_validation_and_duplicates(self, mock_perms):
        mock_perms.return_value = {"manage_recruitment_qualifications"}
        for bad in ["", "   ", "\n\t"]:
            self.assertEqual(
                self.client.post("/api/recruitment/qualifications", json={"name": bad}, headers=self.headers).status_code,
                422,
            )
        for dup in ["b.sc chemistry", "  B.SC CHEMISTRY ", "bba"]:
            self.assertEqual(
                self.client.post("/api/recruitment/qualifications", json={"name": dup}, headers=self.headers).status_code,
                409,
            )
        res_ok = self.client.post(
            "/api/recruitment/qualifications",
            json={"name": "  PhD Chemistry  ", "description": "  Doctorate  "},
            headers=self.headers,
        )
        self.assertEqual(res_ok.status_code, 201)
        self.assertEqual(res_ok.json()["name"], "PhD Chemistry")
        self.assertEqual(res_ok.json()["description"], "Doctorate")

        # Literal '%' wildcard does not falsely match existing rows
        self.assertEqual(
            self.client.post("/api/recruitment/qualifications", json={"name": "%"}, headers=self.headers).status_code,
            201,
        )

        # DB race 23505 -> 409
        err_qb = MockQueryBuilder(select_data=list(self.qualifications))
        def fail_insert(*args, **kwargs):
            raise self._make_http_error(409, "23505", "duplicate")
        err_qb.insert = fail_insert
        self.mock_db.table.side_effect = lambda t: (
            MockQueryBuilder(select_data=self.app_user_rows) if t == "app_users" else err_qb
        )
        self.assertEqual(
            self.client.post("/api/recruitment/qualifications", json={"name": "Diploma IT"}, headers=self.headers).status_code,
            409,
        )

    @patch("rbac_utils.get_user_permissions")
    def test_rename_and_update_qualification_rpc(self, mock_perms):
        mock_perms.return_value = {"manage_recruitment_qualifications"}
        self.assertEqual(self.client.patch("/api/recruitment/qualifications/1", json={}, headers=self.headers).status_code, 422)
        self.assertEqual(self.client.patch("/api/recruitment/qualifications/1", json={"name": "   "}, headers=self.headers).status_code, 422)
        self.assertEqual(self.client.patch("/api/recruitment/qualifications/1", json={"name": None}, headers=self.headers).status_code, 422)
        self.assertEqual(self.client.patch("/api/recruitment/qualifications/1", json={"name": " bba "}, headers=self.headers).status_code, 409)

        self.mock_db.rpc.return_value = {
            "qualification_id": 1,
            "name": "B.Sc (Chemistry)",
            "description": "Updated",
            "is_active": True,
            "updated_leads_count": 2,
        }
        res_ok = self.client.patch(
            "/api/recruitment/qualifications/1",
            json={"name": "  B.Sc (Chemistry)  ", "description": "  Updated  "},
            headers=self.headers,
        )
        self.assertEqual(res_ok.status_code, 200)
        self.assertEqual(res_ok.json()["updated_leads_count"], 2)
        self.mock_db.rpc.assert_called_with(
            "rename_recruitment_qualification",
            {
                "p_qualification_id": 1,
                "p_new_name": "B.Sc (Chemistry)",
                "p_description": "Updated",
                "p_update_description": True,
            },
        )

        # Error mappings
        self.mock_db.rpc.side_effect = self._make_http_error(404, "P0002", "not found")
        self.assertEqual(self.client.patch("/api/recruitment/qualifications/999", json={"name": "NewQual"}, headers=self.headers).status_code, 404)
        self.mock_db.rpc.side_effect = self._make_http_error(409, "23505", "dup")
        self.assertEqual(self.client.patch("/api/recruitment/qualifications/1", json={"name": "NewQual2"}, headers=self.headers).status_code, 409)
        self.mock_db.rpc.side_effect = self._make_http_error(404, "PGRST202", "missing rpc")
        self.assertEqual(self.client.patch("/api/recruitment/qualifications/1", json={"name": "NewQual3"}, headers=self.headers).status_code, 503)

        # Description-only update skips RPC
        self.mock_db.rpc.reset_mock()
        self.mock_db.rpc.side_effect = None
        res_desc = self.client.patch("/api/recruitment/qualifications/1", json={"description": "Only desc"}, headers=self.headers)
        self.assertEqual(res_desc.status_code, 200)
        self.mock_db.rpc.assert_not_called()

    @patch("rbac_utils.get_user_permissions")
    def test_delete_qualification_rpc_and_conflict(self, mock_perms):
        mock_perms.return_value = {"manage_recruitment_qualifications"}
        self.mock_db.rpc.return_value = {"deleted": True, "qualification_id": 2, "name": "BBA"}
        res_ok = self.client.delete("/api/recruitment/qualifications/2", headers=self.headers)
        self.assertEqual(res_ok.status_code, 200)
        self.assertTrue(res_ok.json()["deleted"])
        self.mock_db.rpc.assert_called_with("delete_recruitment_qualification", {"p_qualification_id": 2})

        self.mock_db.rpc.side_effect = self._make_http_error(
            409,
            "23503",
            'Cannot delete qualification "B.Sc Chemistry" because 2 candidate(s) use it. Update those candidates to another qualification first.',
        )
        res_409 = self.client.delete("/api/recruitment/qualifications/1", headers=self.headers)
        self.assertEqual(res_409.status_code, 409)
        self.assertIn("Update those candidates", res_409.json()["detail"])

        self.mock_db.rpc.side_effect = self._make_http_error(404, "P0002", "not found")
        self.assertEqual(self.client.delete("/api/recruitment/qualifications/999", headers=self.headers).status_code, 404)

        self.mock_db.rpc.side_effect = self._make_http_error(404, "PGRST202", "missing rpc")
        self.assertEqual(self.client.delete("/api/recruitment/qualifications/2", headers=self.headers).status_code, 503)


class TestRecruitmentMonthFilterAndScreening(unittest.TestCase):
    """Test IST month-wise candidate filtering and screening options compatibility."""

    JWT_SECRET = "test-month-filter-jwt-secret-key-at-least-32-chars"

    def setUp(self):
        clear_token_cache()
        clear_user_permission_cache()
        self.env_patcher = patch.dict(os.environ, {"SUPABASE_JWT_SECRET": self.JWT_SECRET})
        self.env_patcher.start()

        self.app = FastAPI()
        self.app.include_router(router, prefix="/api/recruitment")
        self.captured_calls = []
        self.mock_db = MagicMock()
        self.app_user_rows = [{"email": "hr@parulchem.com", "role": "hr_&_administration", "is_active": True}]
        self.app.dependency_overrides[get_db] = lambda: self.mock_db
        self.client = TestClient(self.app)
        self.headers = {"Authorization": f"Bearer {self._make_token('hr@parulchem.com')}"}

    def tearDown(self):
        self.env_patcher.stop()
        clear_token_cache()
        clear_user_permission_cache()

    def _make_token(self, email: str) -> str:
        now = int(time.time())
        return jwt.encode(
            {"sub": f"uid-{email}", "email": email, "aud": "authenticated", "exp": now + 3600},
            self.JWT_SECRET,
            algorithm="HS256",
        )

    def test_compute_month_range_utc_boundaries(self):
        from routers.recruitment import compute_month_range_utc

        # Standard month (IST is UTC+05:30)
        start, end = compute_month_range_utc("2026-11")
        self.assertEqual(start, "2026-10-31T18:30:00Z")
        self.assertEqual(end, "2026-11-30T18:30:00Z")

        # December -> January year rollover
        start_dec, end_dec = compute_month_range_utc("2026-12")
        self.assertEqual(start_dec, "2026-11-30T18:30:00Z")
        self.assertEqual(end_dec, "2026-12-31T18:30:00Z")

        # Leap year February (2024) vs non-leap (2026)
        self.assertEqual(compute_month_range_utc("2024-02"), ("2024-01-31T18:30:00Z", "2024-02-29T18:30:00Z"))
        self.assertEqual(compute_month_range_utc("2026-02"), ("2026-01-31T18:30:00Z", "2026-02-28T18:30:00Z"))

        # Invalid month formats -> 422
        for bad in ["2026-00", "2026-13", "26-11", "2026/11", "invalid"]:
            with self.subTest(month=bad):
                with self.assertRaises(HTTPException) as ctx:
                    compute_month_range_utc(bad)
                self.assertEqual(ctx.exception.status_code, 422)

    @patch("rbac_utils.get_user_permissions")
    def test_get_leads_with_month_and_combined_filters(self, mock_perms):
        mock_perms.return_value = {"view_recruitment"}

        qb = MagicMock()
        qb.select.return_value = qb
        qb.eq.side_effect = lambda col, val: (self.captured_calls.append(("eq", col, val)), qb)[1]
        qb.gte.side_effect = lambda col, val: (self.captured_calls.append(("gte", col, val)), qb)[1]
        qb.lt.side_effect = lambda col, val: (self.captured_calls.append(("lt", col, val)), qb)[1]
        qb.or_.side_effect = lambda expr: (self.captured_calls.append(("or", expr)), qb)[1]
        qb.order.return_value = qb
        qb.range.side_effect = lambda s, e: (self.captured_calls.append(("range", s, e)), qb)[1]
        qb.execute.return_value = MagicMock(data=[{"lead_id": 1, "created_at": "2026-11-10T05:00:00Z"}], count=1)

        self.mock_db.table.side_effect = lambda t: (
            MockQueryBuilder(select_data=self.app_user_rows) if t == "app_users" else qb
        )

        # Combined month + status + category + search + pagination
        res = self.client.get(
            "/api/recruitment/leads?month=2026-11&status=Shortlisted&category_id=3&search=ramesh&limit=10&offset=20",
            headers=self.headers,
        )
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["total"], 1)
        self.assertIn(("gte", "created_at", "2026-10-31T18:30:00Z"), self.captured_calls)
        self.assertIn(("lt", "created_at", "2026-11-30T18:30:00Z"), self.captured_calls)
        self.assertIn(("eq", "status", "Shortlisted"), self.captured_calls)
        self.assertIn(("eq", "category_id", 3), self.captured_calls)
        self.assertIn(("range", 20, 29), self.captured_calls)

        # Invalid month -> 422
        self.assertEqual(
            self.client.get("/api/recruitment/leads?month=2026-99", headers=self.headers).status_code,
            422,
        )

        # All Months (no month param) -> no created_at range filter applied
        self.captured_calls.clear()
        res_all = self.client.get("/api/recruitment/leads", headers=self.headers)
        self.assertEqual(res_all.status_code, 200)
        self.assertFalse(any(c[0] in ("gte", "lt") for c in self.captured_calls))

    @patch("rbac_utils.get_user_permissions")
    def test_screening_options_round_trip_including_legacy(self, mock_perms):
        mock_perms.return_value = {"manage_recruitment"}

        for val in ["No", "Onsite", "Remote", "No - Local Only"]:
            with self.subTest(willing_to_relocate=val):
                lead_qb = MockQueryBuilder(
                    select_data=[{"lead_id": 10, "status": "Lead Generated"}],
                    update_return=[{
                        "lead_id": 10,
                        "status": "Lead Generated",
                        "questionnaire_responses": {"willing_to_relocate": val},
                    }],
                )
                self.mock_db.table.side_effect = lambda t, q=lead_qb: (
                    MockQueryBuilder(select_data=self.app_user_rows) if t == "app_users" else q
                )
                res = self.client.patch(
                    "/api/recruitment/leads/10",
                    json={"questionnaire_responses": {"willing_to_relocate": val}},
                    headers=self.headers,
                )
                self.assertEqual(res.status_code, 200)
                self.assertEqual(
                    res.json()["questionnaire_responses"]["willing_to_relocate"], val
                )


if __name__ == "__main__":
    unittest.main()


