/*
 * Copyright (c) 2026 Atharva Kusumbia
 *
 * This source code is licensed under the AGPL v3 license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * @file tests/schema_validation_test.cpp
 * @brief Response schema validation (issue #628).
 *
 * The cases that matter here are the ones where a wrong answer is *quiet*: a
 * body reported clean because the keyword forbidding it was never evaluated, a
 * `$ref` that resolved to nothing, a verdict that says `valid: false` when
 * nothing was checked at all. Each of those has a test that fails if the
 * guarding line is removed.
 */

#include "nested_json.hpp"
#include "optional_assert.hpp"
#include "vayu/core/constants.hpp"
#include "vayu/core/openapi_document.hpp"
#include "vayu/core/schema_error_text.hpp"
#include "vayu/core/schema_validation.hpp"

#include <gtest/gtest.h>
#include <nlohmann/json.hpp>

#include <algorithm>
#include <cstddef>
#include <filesystem>
#include <fstream>
#include <set>
#include <sstream>
#include <string>
#include <string_view>
#include <tuple>
#include <utility>
#include <vector>

using nlohmann::json;
using namespace vayu::core;

namespace {

/// The stored `response_schemas` text for one operation declaring one response.
std::string one_operation_index (const json& schema,
const std::string& status       = "200",
const std::string& content_type = "application/json",
const json& ref_roots           = json::object ()) {
    json index;
    index["refRoots"]   = ref_roots;
    index["operations"] = json::array (
    { json{ { "operationId", "getPet" }, { "method", "GET" }, { "path", "/pets/{petId}" },
    { "responses",
    json::array ({ json{ { "status", status }, { "contentType", content_type },
    { "schema", schema } } }) } } });
    return index.dump ();
}

/// The most a derived index may hold; far above anything these documents reach.
constexpr size_t INDEX_CAP = size_t{ 1024 } * 1024;

const char* const GET_PET = R"({"operationId":"getPet","method":"GET","path":"/pets/{petId}"})";

json pet_schema () {
    return json::parse (R"({
        "type": "object",
        "required": ["id", "name"],
        "properties": {"id": {"type": "integer"}, "name": {"type": "string"}}
    })");
}

} // namespace

// ─── The verdict shape ──────────────────────────────────────────────────────

TEST (SchemaValidationPayloadTest, UncheckedCarriesAReasonAndNoValidity) {
    ValidationVerdict verdict;
    verdict.reason = UncheckedReason::NoSchemaForStatus;

    const auto node = build_validation_payload (verdict);
    EXPECT_FALSE (node["checked"].get<bool> ());
    EXPECT_EQ (node["reason"].get<std::string> (), "no_schema_for_status");
    // The point of the whole node: an unchecked response must not carry a
    // validity a reader would render as a contract failure.
    EXPECT_FALSE (node.contains ("valid"));
}

TEST (SchemaValidationPayloadTest, CheckedAlwaysCarriesTheTotal) {
    ValidationVerdict verdict;
    verdict.checked        = true;
    verdict.valid          = true;
    verdict.failures_total = 0;

    const auto node = build_validation_payload (verdict);
    EXPECT_TRUE (node["checked"].get<bool> ());
    EXPECT_TRUE (node["valid"].get<bool> ());
    // Present even at zero: a reader comparing the shown list against the total
    // needs the number to be there to compare with.
    ASSERT_TRUE (node.contains ("failuresTotal"));
    EXPECT_EQ (node["failuresTotal"].get<size_t> (), 0u);
}

// ─── Matching ───────────────────────────────────────────────────────────────

TEST (ResponseSchemaIndexTest, ValidBodyPasses) {
    const auto index = ResponseSchemaIndex::parse (one_operation_index (pet_schema ()));
    ASSERT_HAS_VALUE (index);

    const auto verdict =
    index->check (GET_PET, 200, "application/json", R"({"id":1,"name":"Rex"})");
    EXPECT_TRUE (verdict.checked);
    EXPECT_TRUE (verdict.valid);
    EXPECT_EQ (verdict.failures_total, 0u);
    EXPECT_EQ (verdict.matched_status, "200");
    EXPECT_EQ (verdict.matched_content_type, "application/json");
}

TEST (ResponseSchemaIndexTest, InvalidBodyFailsAndNamesWhere) {
    const auto index = ResponseSchemaIndex::parse (one_operation_index (pet_schema ()));
    ASSERT_HAS_VALUE (index);

    const auto verdict = index->check (GET_PET, 200, "application/json", R"({"id":"one"})");
    EXPECT_TRUE (verdict.checked);
    EXPECT_FALSE (verdict.valid);
    ASSERT_FALSE (verdict.failures.empty ());
    EXPECT_GE (verdict.failures_total, 1u);
    // The path locates the problem inside the body, which is the whole value of
    // a failure over a boolean.
    bool named_id = false;
    for (const auto& failure : verdict.failures) {
        if (failure.path.find ("id") != std::string::npos) {
            named_id = true;
        }
    }
    EXPECT_TRUE (named_id);
}

TEST (ResponseSchemaIndexTest, ContentTypeParametersAreIgnored) {
    const auto index = ResponseSchemaIndex::parse (one_operation_index (pet_schema ()));
    ASSERT_HAS_VALUE (index);

    const auto verdict = index->check (
    GET_PET, 200, "application/json; charset=utf-8", R"({"id":1,"name":"Rex"})");
    EXPECT_TRUE (verdict.checked);
    EXPECT_TRUE (verdict.valid);
}

TEST (ResponseSchemaIndexTest, ExactStatusWinsOverARange) {
    json index;
    index["operations"] = json::array (
    { json{ { "operationId", "getPet" }, { "method", "GET" }, { "path", "/pets/{petId}" },
    { "responses",
    json::array ({ json{ { "status", "2XX" }, { "contentType", "application/json" },
                   { "schema", json{ { "type", "string" } } } },
    json{ { "status", "200" }, { "contentType", "application/json" },
    { "schema", json{ { "type", "object" } } } } }) } } });

    const auto parsed = ResponseSchemaIndex::parse (index.dump ());
    ASSERT_HAS_VALUE (parsed);

    // The object passes only if the `200` schema was chosen; the `2XX` one
    // demands a string. Two distinct promises, and 200 answers the specific one.
    const auto verdict = parsed->check (GET_PET, 200, "application/json", R"({"id":1})");
    EXPECT_TRUE (verdict.checked);
    EXPECT_TRUE (verdict.valid);
    EXPECT_EQ (verdict.matched_status, "200");
}

TEST (ResponseSchemaIndexTest, RangeAndDefaultAnswerWhenNothingExactDoes) {
    const auto ranged =
    ResponseSchemaIndex::parse (one_operation_index (pet_schema (), "2XX"));
    ASSERT_HAS_VALUE (ranged);
    EXPECT_EQ (
    ranged->check (GET_PET, 201, "application/json", R"({"id":1,"name":"a"})").matched_status,
    "2XX");

    const auto fallback =
    ResponseSchemaIndex::parse (one_operation_index (pet_schema (), "default"));
    ASSERT_HAS_VALUE (fallback);
    EXPECT_EQ (
    fallback->check (GET_PET, 503, "application/json", R"({"id":1,"name":"a"})").matched_status,
    "default");
}

TEST (ResponseSchemaIndexTest, AWildcardMediaTypeAnswersWhenNothingExactDoes) {
    const auto index =
    ResponseSchemaIndex::parse (one_operation_index (pet_schema (), "200", "*/*"));
    ASSERT_HAS_VALUE (index);

    const auto verdict =
    index->check (GET_PET, 200, "application/hal+json", R"({"id":1,"name":"Rex"})");
    EXPECT_TRUE (verdict.checked);
    EXPECT_TRUE (verdict.valid);
}

TEST (ResponseSchemaIndexTest, EveryUncheckableCaseNamesItself) {
    const auto index = ResponseSchemaIndex::parse (one_operation_index (pet_schema ()));
    ASSERT_HAS_VALUE (index);
    const std::string body = R"({"id":1,"name":"Rex"})";

    // Not an operation at all.
    auto verdict = index->check ("", 200, "application/json", body);
    EXPECT_FALSE (verdict.checked);
    ASSERT_HAS_VALUE (verdict.reason);
    EXPECT_EQ (*verdict.reason, UncheckedReason::NoOperation);

    // An identity the document does not declare.
    verdict = index->check (
    R"({"method":"GET","path":"/ghosts"})", 200, "application/json", body);
    ASSERT_HAS_VALUE (verdict.reason);
    EXPECT_EQ (*verdict.reason, UncheckedReason::OperationNotDeclared);

    // A status nothing covers.
    verdict = index->check (GET_PET, 404, "application/json", body);
    ASSERT_HAS_VALUE (verdict.reason);
    EXPECT_EQ (*verdict.reason, UncheckedReason::NoSchemaForStatus);

    // A media type nothing declares.
    verdict = index->check (GET_PET, 200, "text/html", body);
    ASSERT_HAS_VALUE (verdict.reason);
    EXPECT_EQ (*verdict.reason, UncheckedReason::NoSchemaForContentType);

    // A transport error is not a status the contract failed to declare.
    verdict = index->check (GET_PET, 0, "", "");
    ASSERT_HAS_VALUE (verdict.reason);
    EXPECT_EQ (*verdict.reason, UncheckedReason::NoResponse);

    // A body no JSON Schema can speak about.
    verdict = index->check (GET_PET, 200, "application/json", "<html></html>");
    ASSERT_HAS_VALUE (verdict.reason);
    EXPECT_EQ (*verdict.reason, UncheckedReason::BodyNotJson);
}

namespace {

/// The stored `response_schemas` text for `GET /pets/{petId}` declaring
/// @p responses (rows as `response_schemas_of` writes them).
std::string pet_index_with (const json& responses) {
    json index;
    index["operations"] = json::array ({ json{ { "operationId", "getPet" },
    { "method", "GET" }, { "path", "/pets/{petId}" }, { "responses", responses } } });
    return index.dump ();
}

json status_only_row (const std::string& status) {
    return json{ { "status", status }, { "contentType", "" } };
}

json schema_row (const std::string& status) {
    return json{ { "status", status }, { "contentType", "application/json" },
        { "schema", pet_schema () } };
}

const char* const NOT_A_PET_BODY = R"({"id":"not a number"})";

} // namespace

TEST (ResponseSchemaIndexTest, AStatusWithNoSchemaIsNotJudgedByDefault) {
    // #3028: the `200` declares no schema, so the `default` that does must not
    // judge its body. Build the status list from the schemaful rows alone and
    // the 200 body below is checked against `default` and fails.
    const auto index = ResponseSchemaIndex::parse (pet_index_with (
    json::array ({ status_only_row ("200"), schema_row ("default") })));
    ASSERT_HAS_VALUE (index);

    const auto declared = index->check (GET_PET, 200, "application/json", NOT_A_PET_BODY);
    EXPECT_FALSE (declared.checked);
    ASSERT_HAS_VALUE (declared.reason);
    EXPECT_EQ (*declared.reason, UncheckedReason::NoSchemaForStatus);
    EXPECT_TRUE (declared.matched_status.empty ());

    // `default` still answers for a status nothing else declares.
    const auto other = index->check (GET_PET, 500, "application/json", NOT_A_PET_BODY);
    EXPECT_TRUE (other.checked);
    EXPECT_FALSE (other.valid);
    EXPECT_EQ (other.matched_status, "default");
}

TEST (ResponseSchemaIndexTest, AnExactStatusWithNoSchemaIsNotJudgedByARange) {
    const auto index = ResponseSchemaIndex::parse (
    pet_index_with (json::array ({ status_only_row ("404"), schema_row ("4XX") })));
    ASSERT_HAS_VALUE (index);

    const auto declared = index->check (GET_PET, 404, "application/json", NOT_A_PET_BODY);
    EXPECT_FALSE (declared.checked);
    ASSERT_HAS_VALUE (declared.reason);
    EXPECT_EQ (*declared.reason, UncheckedReason::NoSchemaForStatus);
    EXPECT_NE (declared.matched_status, "4XX");

    const auto ranged = index->check (GET_PET, 418, "application/json", NOT_A_PET_BODY);
    EXPECT_TRUE (ranged.checked);
    EXPECT_EQ (ranged.matched_status, "4XX");
}

TEST (ResponseSchemaIndexTest, ARangeWithNoSchemaIsNotJudgedByDefault) {
    const auto index = ResponseSchemaIndex::parse (pet_index_with (
    json::array ({ status_only_row ("2XX"), schema_row ("default") })));
    ASSERT_HAS_VALUE (index);

    const auto verdict = index->check (GET_PET, 201, "application/json", NOT_A_PET_BODY);
    EXPECT_FALSE (verdict.checked);
    ASSERT_HAS_VALUE (verdict.reason);
    EXPECT_EQ (*verdict.reason, UncheckedReason::NoSchemaForStatus);
}

TEST (ResponseSchemaIndexTest, AnOperationThatDeclaresOnlySchemalessStatusesIsStillDeclared) {
    // `operation_not_declared` means the operation is not in the spec; a
    // 204-only one is, and its answer is about the status.
    const auto index = ResponseSchemaIndex::parse (
    pet_index_with (json::array ({ status_only_row ("204") })));
    ASSERT_HAS_VALUE (index);
    EXPECT_EQ (index->size (), 1u);

    auto verdict = index->check (GET_PET, 204, "", "");
    EXPECT_FALSE (verdict.checked);
    ASSERT_HAS_VALUE (verdict.reason);
    EXPECT_EQ (*verdict.reason, UncheckedReason::NoSchemaForStatus);

    // A status it does not declare: the same reason, as for any operation.
    verdict = index->check (GET_PET, 200, "application/json", NOT_A_PET_BODY);
    ASSERT_HAS_VALUE (verdict.reason);
    EXPECT_EQ (*verdict.reason, UncheckedReason::NoSchemaForStatus);

    verdict = index->check (R"({"method":"GET","path":"/ghosts"})", 204, "", "");
    ASSERT_HAS_VALUE (verdict.reason);
    EXPECT_EQ (*verdict.reason, UncheckedReason::OperationNotDeclared);
}

TEST (ResponseSchemaIndexTest, AStatusWithSchemasStillAnswersForAMediaTypeItDoesNotDeclare) {
    // The status declares a schema, so a mismatching media type is still
    // `no_schema_for_content_type`, even with a status-only row beside it.
    const auto index = ResponseSchemaIndex::parse (
    pet_index_with (json::array ({ status_only_row ("404"), schema_row ("200") })));
    ASSERT_HAS_VALUE (index);

    const auto verdict = index->check (GET_PET, 200, "text/html", "<p/>");
    ASSERT_HAS_VALUE (verdict.reason);
    EXPECT_EQ (*verdict.reason, UncheckedReason::NoSchemaForContentType);
}

TEST (ResponseSchemaIndexTest, AStatusOnlyRowNeedsNoMediaTypeToMatch) {
    // An empty content type must not select the status-only row as though it
    // declared a media type: the response below has none and still is not
    // checked against anything.
    const auto index = ResponseSchemaIndex::parse (pet_index_with (
    json::array ({ status_only_row ("200"), schema_row ("default") })));
    ASSERT_HAS_VALUE (index);

    const auto verdict = index->check (GET_PET, 200, "", NOT_A_PET_BODY);
    EXPECT_FALSE (verdict.checked);
    ASSERT_HAS_VALUE (verdict.reason);
    EXPECT_EQ (*verdict.reason, UncheckedReason::NoSchemaForStatus);
}

TEST (ResponseSchemaIndexTest, OnlyAStatusAndNothingElseMakesAStatusOnlyRow) {
    // Rows that state a media type with no schema, a schema with no media type,
    // or no status are junk and declare nothing - the `200` below must stay
    // undeclared so `default` still answers it.
    const auto index = ResponseSchemaIndex::parse (pet_index_with (
    json::array ({ json{ { "status", "200" }, { "contentType", "application/json" } },
    json{ { "status", "200" }, { "schema", pet_schema () } }, json{ { "contentType", "" } },
    json{ { "status", "" }, { "contentType", "" } }, schema_row ("default") })));
    ASSERT_HAS_VALUE (index);

    const auto verdict = index->check (GET_PET, 200, "application/json", NOT_A_PET_BODY);
    EXPECT_TRUE (verdict.checked);
    EXPECT_EQ (verdict.matched_status, "default");
}

TEST (ResponseSchemaIndexTest, AStatusOnlyRowWithoutAContentTypeKeyReadsTheSame) {
    const auto index = ResponseSchemaIndex::parse (pet_index_with (
    json::array ({ json{ { "status", "200" } }, schema_row ("default") })));
    ASSERT_HAS_VALUE (index);

    const auto verdict = index->check (GET_PET, 200, "application/json", NOT_A_PET_BODY);
    EXPECT_FALSE (verdict.checked);
}

TEST (ResponseSchemaIndexTest, TheDerivedIndexJudgesEachStatusByItsOwnDeclaration) {
    // End to end from the document, both dialects: the writer's rows and the
    // reader's rule have to agree on what a schema-less status is.
    const std::string v3 =
    R"({"openapi":"3.0.0","paths":{"/pets/{petId}":{"get":{"operationId":"getPet","responses":{)"
    R"("200":{"description":"ok"},"404":{"description":"missing"},)"
    R"("4XX":{"content":{"application/json":{"schema":{"type":"object","required":["code"]}}}},)"
    R"("default":{"content":{"application/json":{"schema":{"type":"object","required":["code"]}}}}}}}}})";
    const std::string v2 =
    R"({"swagger":"2.0","paths":{"/pets/{petId}":{"get":{"operationId":"getPet","responses":{)"
    R"("200":{"description":"ok"},"404":{"description":"missing"},)"
    R"("default":{"description":"err","schema":{"type":"object","required":["code"]}}}}}}})";

    for (const std::string& document : { v3, v2 }) {
        const auto derived = derive_spec_indexes (document, INDEX_CAP);
        ASSERT_TRUE (derived.ok ()) << derived.error;
        const auto index = ResponseSchemaIndex::parse (derived.response_schemas);
        ASSERT_HAS_VALUE (index);

        for (const int status : { 200, 404 }) {
            const auto verdict =
            index->check (GET_PET, status, "application/json", R"({"message":"x"})");
            EXPECT_FALSE (verdict.checked) << status << " in " << document;
            ASSERT_HAS_VALUE (verdict.reason);
            EXPECT_EQ (*verdict.reason, UncheckedReason::NoSchemaForStatus);
        }
        const auto judged =
        index->check (GET_PET, 500, "application/json", R"({"message":"x"})");
        EXPECT_TRUE (judged.checked) << document;
        EXPECT_FALSE (judged.valid) << document;
    }
}

TEST (ResponseSchemaIndexTest, IdentityResolvesByOperationIdBeforeThePath) {
    // The path moved and the operationId did not: the document still describes
    // this request, and following the operationId is what says so.
    const auto index = ResponseSchemaIndex::parse (one_operation_index (pet_schema ()));
    ASSERT_HAS_VALUE (index);

    const auto verdict =
    index->check (R"({"operationId":"getPet","method":"GET","path":"/v2/pets/{petId}"})",
    200, "application/json", R"({"id":1,"name":"Rex"})");
    EXPECT_TRUE (verdict.checked);
    EXPECT_TRUE (verdict.valid);
}

TEST (ResponseSchemaIndexTest, AnAbsentIndexIsNotAnEmptyContract) {
    EXPECT_FALSE (ResponseSchemaIndex::parse ("").has_value ());
    EXPECT_FALSE (ResponseSchemaIndex::parse ("not json").has_value ());
    EXPECT_FALSE (ResponseSchemaIndex::parse ("[]").has_value ());
    EXPECT_FALSE (ResponseSchemaIndex::parse (R"({"operations":"nope"})").has_value ());
}

TEST (ResponseSchemaIndexTest, OneUnusableRowDoesNotCostTheDocumentItsIndex) {
    json index;
    index["operations"] = json::array ({ json{ { "path", "/pets" } }, // no method
    json{ { "operationId", "getPet" }, { "method", "GET" }, { "path", "/pets/{petId}" },
    { "responses",
    json::array ({ json{ { "status", "200" },
    { "contentType", "application/json" }, { "schema", pet_schema () } } }) } } });

    const auto parsed = ResponseSchemaIndex::parse (index.dump ());
    ASSERT_HAS_VALUE (parsed);
    EXPECT_EQ (parsed->size (), 1u);
    EXPECT_TRUE (
    parsed->check (GET_PET, 200, "application/json", R"({"id":1,"name":"a"})").checked);
}

// ─── Shared ref roots ───────────────────────────────────────────────────────

TEST (ResponseSchemaRefTest, RefsResolveThroughTheSharedRoots) {
    const auto ref_roots = json::parse (R"({"components": {"schemas": {
        "Pet": {"type":"object","required":["tag"],
                "properties":{"tag":{"$ref":"#/components/schemas/Tag"}}},
        "Tag": {"type":"object","required":["name"],
                "properties":{"name":{"type":"string"}}}
    }}})");
    const auto index     = ResponseSchemaIndex::parse (
    one_operation_index (json::parse (R"({"$ref":"#/components/schemas/Pet"})"),
    "200", "application/json", ref_roots));
    ASSERT_HAS_VALUE (index);

    // Nested through two refs - the assertion that reddens if the shared roots
    // stop being merged in, because an unresolvable `$ref` validates nothing.
    const auto bad =
    index->check (GET_PET, 200, "application/json", R"({"tag":{"name":42}})");
    EXPECT_TRUE (bad.checked);
    EXPECT_FALSE (bad.valid);

    const auto good =
    index->check (GET_PET, 200, "application/json", R"({"tag":{"name":"good"}})");
    EXPECT_TRUE (good.valid);
}

TEST (ResponseSchemaRefTest, ARecursiveSchemaTerminates) {
    const auto ref_roots = json::parse (R"({"components": {"schemas": {
        "Node": {"type":"object","required":["name"],
                 "properties":{"name":{"type":"string"},
                               "child":{"$ref":"#/components/schemas/Node"}}}
    }}})");
    const auto index     = ResponseSchemaIndex::parse (
    one_operation_index (json::parse (R"({"$ref":"#/components/schemas/Node"})"),
    "200", "application/json", ref_roots));
    ASSERT_HAS_VALUE (index);

    const auto verdict = index->check (GET_PET, 200, "application/json",
    R"({"name":"a","child":{"name":"b","child":{"name":"c"}}})");
    EXPECT_TRUE (verdict.checked);
    EXPECT_TRUE (verdict.valid);
}

// ─── A body nested past the bound is not JSON ───────────────────────────────

namespace {

constexpr size_t BODY_DEPTH = constants::elements::MAX_BODY_DEPTH;

/// Checks @p body against a schema every nesting of `a` satisfies, so the
/// depth bound is the only thing that can turn a deep body into a non-verdict.
ValidationVerdict check_against_any_depth (const std::string& body) {
    const auto ref_roots = json::parse (R"({"components": {"schemas": {
        "Any": {"additionalProperties":{"$ref":"#/components/schemas/Any"}}
    }}})");
    const auto index     = ResponseSchemaIndex::parse (
    one_operation_index (json::parse (R"({"$ref":"#/components/schemas/Any"})"),
    "200", "application/json", ref_roots));
    if (!index) {
        ADD_FAILURE () << "the any-depth schema did not index";
        return {};
    }
    return index->check (GET_PET, 200, "application/json", body);
}

} // namespace

TEST (ResponseSchemaDepthTest, ABodyAtTheBoundIsValidated) {
    const auto verdict =
    check_against_any_depth (vayu::tests::nested_object_text (BODY_DEPTH, "1"));
    EXPECT_TRUE (verdict.checked);
    EXPECT_TRUE (verdict.valid);
}

TEST (ResponseSchemaDepthTest, ABodyOneLevelPastTheBoundIsNotJson) {
    const auto verdict =
    check_against_any_depth (vayu::tests::nested_object_text (BODY_DEPTH + 1, "1"));
    EXPECT_FALSE (verdict.checked);
    ASSERT_HAS_VALUE (verdict.reason);
    EXPECT_EQ (*verdict.reason, UncheckedReason::BodyNotJson);
}

// ─── Dialect honesty ────────────────────────────────────────────────────────

TEST (SchemaDialectTest, UnevaluatedKeywordsAreNamedAndCounted) {
    const auto schema = json::parse (R"({
        "type": "object",
        "properties": {"a": {"type": "string"}},
        "unevaluatedProperties": false,
        "allOf": [{"prefixItems": [{"type": "string"}]}]
    })");
    const auto found  = collect_unevaluated_keywords (schema, json::object ());

    std::map<std::string, size_t> by_name (found.begin (), found.end ());
    EXPECT_EQ (by_name["unevaluatedProperties"], 1u);
    EXPECT_EQ (by_name["prefixItems"], 1u);
}

TEST (SchemaDialectTest, AnUnevaluatedKeywordRidesTheVerdictOfACleanBody) {
    // The case this disclosure exists for: the body passes *because* the
    // keyword forbidding it was never evaluated. Silence here would report a
    // contract as met that was never fully read.
    const auto schema  = json::parse (R"({
        "type": "object",
        "properties": {"a": {"type": "string"}},
        "unevaluatedProperties": false
    })");
    const auto verdict = validate_body_against_schema (
    schema, json::object (), json::parse (R"({"a":"x","b":1})"));

    EXPECT_TRUE (verdict.checked);
    EXPECT_TRUE (verdict.valid);
    ASSERT_EQ (verdict.unevaluated_keywords.size (), 1u);
    EXPECT_EQ (verdict.unevaluated_keywords.front ().first, "unevaluatedProperties");

    const auto node = build_validation_payload (verdict);
    ASSERT_TRUE (node.contains ("unevaluatedKeywords"));
    EXPECT_EQ (node["unevaluatedKeywords"][0]["keyword"].get<std::string> (),
    "unevaluatedProperties");
}

TEST (SchemaDialectTest, APropertyNamedLikeAKeywordIsNotAKeyword) {
    // `properties` holds data names, not keywords. Walking it as if its keys
    // were keywords would report a dialect gap for a body field a document is
    // perfectly entitled to call "nullable".
    const auto schema = json::parse (R"({
        "type": "object",
        "properties": {"nullable": {"type": "boolean"},
                       "unevaluatedProperties": {"type": "string"}}
    })");
    EXPECT_TRUE (collect_unevaluated_keywords (schema, json::object ()).empty ());
}

TEST (SchemaDialectTest, KeywordsAreFoundThroughRefsAndCyclesTerminate) {
    const auto ref_roots = json::parse (R"({"components": {"schemas": {
        "Node": {"type":"object",
                 "unevaluatedProperties": false,
                 "properties": {"child": {"$ref": "#/components/schemas/Node"}}}
    }}})");
    const auto found     = collect_unevaluated_keywords (
    json::parse (R"({"$ref":"#/components/schemas/Node"})"), ref_roots);

    ASSERT_EQ (found.size (), 1u);
    EXPECT_EQ (found.front ().first, "unevaluatedProperties");
}

TEST (SchemaDialectTest, AnOpenApiKeywordThatSurvivedExtractionIsDisclosed) {
    // `nullable` is OpenAPI 3.0's, not JSON Schema's: the app normalises it
    // away when it extracts. One arriving here means that normalisation missed
    // a case, and disclosing it is what keeps the miss from reading as a body
    // that simply failed its type.
    const auto schema = json::parse (R"({"type":"string","nullable":true})");
    const auto found  = collect_unevaluated_keywords (schema, json::object ());

    ASSERT_EQ (found.size (), 1u);
    EXPECT_EQ (found.front ().first, "nullable");
}

TEST (SchemaValidationNullableTest, ANullableObjectBesideAllOfAcceptsNullEndToEnd) {
    // The usual 3.0 spelling of a nullable object (#1895). Revert the union in
    // `apply_nullable` and the `null` below is reported as a type failure.
    const auto indexes = derive_spec_indexes (
    R"({"openapi":"3.0.0","paths":{"/pets/{petId}":{"get":{"operationId":"getPet",)"
    R"("responses":{"200":{"content":{"application/json":{"schema":)"
    R"({"type":"object","properties":{"owner":{"nullable":true,)"
    R"("allOf":[{"$ref":"#/components/schemas/Owner"}]}}}}}}}}}},)"
    R"("components":{"schemas":{"Owner":{"type":"object"}}}})",
    INDEX_CAP);
    ASSERT_TRUE (indexes.ok ()) << indexes.error;

    const auto index = ResponseSchemaIndex::parse (indexes.response_schemas);
    ASSERT_HAS_VALUE (index);

    const auto null_owner =
    index->check (GET_PET, 200, "application/json", R"({"owner":null})");
    EXPECT_TRUE (null_owner.checked);
    EXPECT_TRUE (null_owner.valid)
    << "a null the document permits is not a failure";

    const auto wrong_type =
    index->check (GET_PET, 200, "application/json", R"({"owner":5})");
    EXPECT_TRUE (wrong_type.checked);
    EXPECT_FALSE (wrong_type.valid)
    << "the union must not turn the schema into a free pass";
}

// ─── Bounds ─────────────────────────────────────────────────────────────────

TEST (SchemaValidationBoundsTest, FailuresAreCappedAndTheTotalStaysHonest) {
    json properties = json::object ();
    json required   = json::array ();
    for (int i = 0; i < 30; ++i) {
        const auto name  = "f" + std::to_string (i);
        properties[name] = json{ { "type", "string" } };
        required.push_back (name);
    }
    const json schema{ { "type", "object" }, { "properties", properties },
        { "required", required } };

    const auto verdict =
    validate_body_against_schema (schema, json::object (), json::parse ("{}"));

    EXPECT_TRUE (verdict.checked);
    EXPECT_FALSE (verdict.valid);
    EXPECT_LE (verdict.failures.size (), constants::schema_validation::MAX_FAILURES);
    // The list is bounded; the count is not. A shortened list that also
    // shortened the count would read as a body with ten problems.
    EXPECT_GE (verdict.failures_total, 30u);
}

TEST (SchemaValidationBoundsTest, AFailureMessageIsBounded) {
    const json schema{ { "type", "object" },
        { "properties", json{ { "a", json{ { "type", "integer" } } } } } };
    const json body{ { "a", std::string (5000, 'x') } };

    const auto verdict = validate_body_against_schema (schema, json::object (), body);
    ASSERT_FALSE (verdict.failures.empty ());
    EXPECT_LE (verdict.failures.front ().message.size (),
    constants::schema_validation::MAX_FAILURE_MESSAGE_BYTES + 3);
}

TEST (SchemaValidationBoundsTest, ASchemaTheValidatorRefusesIsUncheckedNotInvalid) {
    // A schema that cannot be loaded means the contract could not be read. The
    // response did not fail it - nothing checked it.
    const json schema{ { "type", "not-a-type" } };
    const auto verdict = validate_body_against_schema (
    schema, json::object (), json::parse (R"({"a":1})"));

    EXPECT_FALSE (verdict.checked);
    ASSERT_HAS_VALUE (verdict.reason);
    EXPECT_EQ (*verdict.reason, UncheckedReason::NoIndex);
}

// The same refusal for a schema a script wrote (#2528) is the validator's
// reason, because that schema's author is the one reading the answer.
TEST (SchemaValidationBoundsTest, AScriptSchemaTheValidatorRefusesNamesWhy) {
    const auto refused = validate_document_against_schema (
    json{ { "type", "not-a-type" } }, json::parse (R"({"a":1})"));
    ASSERT_FALSE (refused.has_value ());
    EXPECT_NE (refused.error ().find ("not-a-type"), std::string::npos)
    << refused.error ();

    const auto judged =
    validate_document_against_schema (json{ { "type", "string" } }, json (1));
    ASSERT_HAS_VALUE (judged);
    EXPECT_TRUE (judged->checked);
    EXPECT_FALSE (judged->valid);
}

// ─── Validity is the validator's verdict (issue #2719) ──────────────────────

namespace {

/// The verdict of @p schema_text against @p value_text, or unchecked after a
/// failure when the validator refused the schema.
ValidationVerdict judge (const char* schema_text, const char* value_text) {
    const auto verdict = validate_document_against_schema (
    json::parse (schema_text), json::parse (value_text));
    if (!verdict.has_value ()) {
        ADD_FAILURE () << schema_text << " was refused: " << verdict.error ();
        return {};
    }
    return *verdict;
}

/// A rejection that also leaves a reason a reader can show: a verdict that says
/// "invalid" with an empty failure list is the shape this guards against.
void expect_rejected (const char* schema_text, const char* value_text) {
    const auto verdict = judge (schema_text, value_text);
    EXPECT_TRUE (verdict.checked) << schema_text << " vs " << value_text;
    EXPECT_FALSE (verdict.valid) << schema_text << " vs " << value_text;
    EXPECT_GE (verdict.failures_total, 1u) << schema_text << " vs " << value_text;
    EXPECT_FALSE (verdict.failures.empty ()) << schema_text << " vs " << value_text;
}

void expect_accepted (const char* schema_text, const char* value_text) {
    const auto verdict = judge (schema_text, value_text);
    EXPECT_TRUE (verdict.checked) << schema_text << " vs " << value_text;
    EXPECT_TRUE (verdict.valid) << schema_text << " vs " << value_text;
    EXPECT_EQ (verdict.failures_total, 0u) << schema_text << " vs " << value_text;
}

} // namespace

// valijson's `propertyNames` returns false and records no error, so a verdict
// read from the recorded errors alone passed `{"aB": 1}`.
TEST (SchemaKeywordVerdictTest, PropertyNamesRejectsANameThatFailsItsSchema) {
    const char* const schema = R"({"propertyNames": {"pattern": "^[a-z]+$"}})";
    expect_accepted (schema, R"({"ab": 1})");
    expect_rejected (schema, R"({"ab": 1, "aB": 2})");

    const auto verdict = judge (schema, R"({"aB": 1})");
    EXPECT_FALSE (verdict.valid);
    EXPECT_EQ (verdict.failures_total, 1u);
    ASSERT_EQ (verdict.failures.size (), 1u);
    // No context survives a constraint that records nothing: the body is the
    // data path, and the schema path is what the message can still name.
    EXPECT_EQ (verdict.failures.front ().path, "");
    EXPECT_NE (verdict.failures.front ().message.find (
               "'propertyNames' at /propertyNames,"),
    std::string::npos)
    << verdict.failures.front ().message;
}

TEST (SchemaKeywordVerdictTest, AFalseSchemaRejectsWithoutClaimingAKeyword) {
    expect_accepted ("true", "1");
    expect_rejected ("false", "1");
    expect_rejected (R"({"properties": {"a": false}})", R"({"a": 1})");

    const auto verdict = judge ("false", "1");
    ASSERT_EQ (verdict.failures.size (), 1u);
    EXPECT_EQ (verdict.failures.front ().message.find ("propertyNames"), std::string::npos)
    << verdict.failures.front ().message;
}

// The message lists every occurrence in the schema's text, not only the one that
// refused: valijson records no context for the one that refused, so it cannot be
// told apart from the rest.
TEST (SchemaKeywordVerdictTest, ASilentRefusalListsEachPropertyNamesPathOnce) {
    // A property literally called "propertyNames" is a name, not the keyword.
    const char* const schema = R"({
        "propertyNames": {"minLength": 1},
        "properties": {"propertyNames": {"type": "object"}},
        "$ref": "#/definitions/named",
        "definitions": {"named": {"propertyNames": {"maxLength": 1}}}
    })";
    const auto verdict       = judge (schema, R"({"ab": 1})");
    ASSERT_EQ (verdict.failures.size (), 1u);
    const std::string& message = verdict.failures.front ().message;
    EXPECT_NE (
    message.find ("at /definitions/named/propertyNames, /propertyNames,"), std::string::npos)
    << message;
    EXPECT_EQ (message.find ("/properties"), std::string::npos) << message;
}

TEST (SchemaKeywordVerdictTest, ASilentRefusalNamesAtMostThreePaths) {
    const char* const schema = R"({
        "propertyNames": {"maxLength": 1},
        "definitions": {
            "a": {"propertyNames": {}}, "b": {"propertyNames": {}},
            "c": {"propertyNames": {}}, "d": {"propertyNames": {}}
        }
    })";
    const auto verdict       = judge (schema, R"({"ab": 1})");
    ASSERT_EQ (verdict.failures.size (), 1u);
    EXPECT_NE (verdict.failures.front ().message.find (
               "/definitions/a/propertyNames, /definitions/b/propertyNames, "
               "/definitions/c/propertyNames and 2 more,"),
    std::string::npos)
    << verdict.failures.front ().message;
}

// ─── A nested `propertyNames` is validated (issue #2729) ────────────────────

namespace {

/// The count `collect_unevaluated_keywords` gives @p keyword for @p schema
/// (zero when it names none).
size_t keyword_gaps (const json& schema,
std::string_view keyword,
const json& ref_roots = json::object ()) {
    for (const auto& [name, count] : collect_unevaluated_keywords (schema, ref_roots)) {
        if (name == keyword) {
            return count;
        }
    }
    return 0;
}

} // namespace

TEST (SchemaKeywordVerdictTest, ANestedPropertyNamesRefusesANameThatFailsItsSchema) {
    const char* const schema =
    R"({"properties": {"o": {"propertyNames": {"pattern": "^[a-z]+$"}}}})";
    expect_accepted (schema, R"({"o": {"ab": 1}})");
    expect_rejected (schema, R"({"o": {"aB": 1}})");
    EXPECT_TRUE (judge (schema, R"({"o": {"aB": 1}})").unevaluated_keywords.empty ());
}

TEST (SchemaKeywordVerdictTest, APropertyNamesIsValidatedWhereverItIsNested) {
    // Each schema nests `propertyNames: {maxLength: 1}`; each body puts a
    // two-letter name where it applies, or under `not` satisfies it.
    const std::vector<std::tuple<std::string, std::string, std::string>> positions = {
        { "properties", R"({"properties": {"o": {"propertyNames": {"maxLength": 1}}}})",
        R"({"o": {"ab": 1}})" },
        { "patternProperties", R"({"patternProperties": {"^x": {"propertyNames": {"maxLength": 1}}}})",
        R"({"x": {"ab": 1}})" },
        { "additionalProperties", R"({"additionalProperties": {"propertyNames": {"maxLength": 1}}})",
        R"({"z": {"ab": 1}})" },
        { "allOf", R"({"allOf": [{"propertyNames": {"maxLength": 1}}]})", R"({"ab": 1})" },
        { "anyOf", R"({"anyOf": [{"propertyNames": {"maxLength": 1}}]})", R"({"ab": 1})" },
        { "oneOf", R"({"oneOf": [{"propertyNames": {"maxLength": 1}}]})", R"({"ab": 1})" },
        { "not", R"({"not": {"propertyNames": {"maxLength": 1}}})", R"({"a": 1})" },
        { "items", R"({"items": {"propertyNames": {"maxLength": 1}}})", R"([{"ab": 1}])" },
        { "tuple items", R"({"items": [{"propertyNames": {"maxLength": 1}}]})", R"([{"ab": 1}])" },
        { "dependencies", R"({"dependencies": {"a": {"propertyNames": {"maxLength": 1}}}})",
        R"({"a": 1, "bc": 2})" },
        { "$ref",
        R"({"properties": {"o": {"$ref": "#/definitions/named"}},
            "definitions": {"named": {"propertyNames": {"maxLength": 1}}}})",
        R"({"o": {"ab": 1}})" },
    };
    for (const auto& [where, schema, body] : positions) {
        const auto verdict = judge (schema.c_str (), body.c_str ());
        EXPECT_FALSE (verdict.valid) << where << ": " << schema << " vs " << body;
        EXPECT_TRUE (verdict.unevaluated_keywords.empty ()) << where;
    }
}

TEST (SchemaKeywordVerdictTest, APropertyNamesBehindADocumentRefIsValidated) {
    const auto ref_roots = json::parse (R"({"components": {"schemas": {
        "Named": {"propertyNames": {"maxLength": 1}}}}})");
    const auto schema = json::parse (R"({"$ref": "#/components/schemas/Named"})");
    EXPECT_TRUE (validate_body_against_schema (schema, ref_roots, json::parse (R"({"a": 1})"))
    .valid);
    EXPECT_FALSE (validate_body_against_schema (schema, ref_roots, json::parse (R"({"ab": 1})"))
    .valid);
    EXPECT_EQ (keyword_gaps (schema, "propertyNames", ref_roots), 0u);
}

TEST (SchemaKeywordVerdictTest, APropertyNamesIsNeverAnUnevaluatedKeyword) {
    const auto schema = json::parse (R"({
        "propertyNames": {"minLength": 1},
        "properties": {"a": {"propertyNames": {"maxLength": 1}}, "b": {"$ref": "#"}},
        "allOf": [{"propertyNames": {"minLength": 1}}],
        "items": {"propertyNames": {"pattern": "^a"}}
    })");
    EXPECT_TRUE (collect_unevaluated_keywords (schema, json::object ()).empty ());
}

TEST (SchemaKeywordVerdictTest, TheRootPropertyNamesIsValidated) {
    const char* const schema = R"({"propertyNames": {"pattern": "^[a-z]+$"}})";
    expect_rejected (schema, R"({"aB": 1})");
    expect_accepted (schema, R"({"ab": 1})");
    EXPECT_TRUE (judge (schema, R"({"aB": 1})").unevaluated_keywords.empty ());
}

// draft-07 `dependencies` maps a property name to a subschema, so a keyword
// under it is as unread as one under `properties` (#2890).
TEST (SchemaKeywordVerdictTest, AnUnevaluatedKeywordUnderDependenciesIsDisclosed) {
    const auto schema = json::parse (R"({
        "dependencies": {"credit_card": {"prefixItems": [{"type": "string"}]}}
    })");
    const auto gaps   = collect_unevaluated_keywords (schema, json::object ());
    ASSERT_EQ (gaps.size (), 1u);
    EXPECT_EQ (gaps.front ().first, "prefixItems");
    EXPECT_EQ (gaps.front ().second, 1u);
}

// The array form lists property names, not a schema: nothing in it is a keyword,
// even a name that spells one.
TEST (SchemaKeywordVerdictTest, TheArrayFormOfDependenciesHoldsNoSubschema) {
    const char* const schema = R"({"dependencies": {"a": ["prefixItems", "nullable"], "b": []}})";
    EXPECT_TRUE (
    collect_unevaluated_keywords (json::parse (schema), json::object ()).empty ());

    const auto verdict = judge (schema, R"({"a": 1, "prefixItems": 2, "nullable": 3})");
    EXPECT_TRUE (verdict.valid);
    EXPECT_TRUE (verdict.unevaluated_keywords.empty ());

    // A malformed list is the validator's to refuse; the walk must not follow it.
    const auto malformed = json::parse (R"({"dependencies": {"c": [{"prefixItems": []}]}})");
    EXPECT_TRUE (collect_unevaluated_keywords (malformed, json::object ()).empty ());
}

// Both spellings side by side: only the object-valued one is walked.
TEST (SchemaKeywordVerdictTest, DependenciesMixingBothFormsDisclosesOnlyTheSchema) {
    const auto schema = json::parse (R"({
        "dependencies": {"a": ["b"], "c": {"prefixItems": [{"type": "string"}]}}
    })");
    EXPECT_EQ (keyword_gaps (schema, "prefixItems"), 1u);
}

// A name under `dependencies` is data, and so is a property called
// "dependencies"; the schema of the latter is still walked.
TEST (SchemaKeywordVerdictTest, ANameCalledDependenciesIsNotTheKeyword) {
    const auto named = json::parse (R"({
        "properties": {"dependencies": {"type": "array", "items": {"type": "string"}}},
        "dependencies": {"nullable": {"type": "object"}}
    })");
    EXPECT_TRUE (collect_unevaluated_keywords (named, json::object ()).empty ());

    const auto nested = json::parse (R"({
        "properties": {"dependencies": {"prefixItems": [{"type": "string"}]}}
    })");
    EXPECT_EQ (keyword_gaps (nested, "prefixItems"), 1u);
}

// A `$ref` back to `#` reaches the root keyword from below, and the body there
// is judged by it as the root body is.
TEST (SchemaKeywordVerdictTest, TheRootPropertyNamesReachedByARefBackToTheRootIsValidated) {
    const char* const schema = R"({
        "propertyNames": {"pattern": "^[a-z]+$"},
        "properties": {"a": {"$ref": "#"}, "b": {"items": {"$ref": "#"}}}
    })";
    expect_rejected (schema, R"({"aB": 1})");
    expect_rejected (schema, R"({"a": {"aB": 1}})");
    expect_rejected (schema, R"({"b": [{"aB": 1}]})");
    expect_accepted (schema, R"({"a": {"b": [{"c": 1}]}})");
    EXPECT_TRUE (judge (schema, R"({"a": {"aB": 1}})").unevaluated_keywords.empty ());
}

// ─── `format` (issue #2581) ─────────────────────────────────────────────────

namespace {

/// What `{"format": <format>}` makes of @p value; unchecked when the validator
/// refused the schema, which every caller below treats as a failure.
ValidationVerdict format_verdict (const std::string& format, const json& value) {
    const auto verdict =
    validate_document_against_schema (json{ { "format", format } }, value);
    if (!verdict.has_value ()) {
        ADD_FAILURE () << "format " << format << " was refused: " << verdict.error ();
        return {};
    }
    return *verdict;
}

bool format_accepts (const std::string& format, const json& value) {
    const auto verdict = format_verdict (format, value);
    return verdict.checked && verdict.valid;
}

bool format_rejects (const std::string& format, const json& value) {
    const auto verdict = format_verdict (format, value);
    return verdict.checked && !verdict.valid;
}

void expect_format (const std::string& format,
const std::vector<std::string>& good,
const std::vector<std::string>& bad) {
    for (const auto& value : good) {
        EXPECT_TRUE (format_accepts (format, value))
        << format << " should accept '" << value << "'";
    }
    for (const auto& value : bad) {
        EXPECT_TRUE (format_rejects (format, value))
        << format << " should reject '" << value << "'";
    }
}

} // namespace

TEST (SchemaFormatTest, EmailIsAnAddrSpec) {
    expect_format ("email",
    { "a@b.co", "first.last+tag@example.com", "x@localhost", "o'brien@sub.example-host.org" },
    { "not-an-email", "", "@b.co", "a@", "a@@b.co", ".a@b.co", "a.@b.co", "a..b@b.co", "a b@b.co",
    "a@-b.co", "a@b..co", "a@b.co.", "a@b_c.co", std::string (65, 'a') + "@b.co" });
}

TEST (SchemaFormatTest, HostnameIsDottedLdhLabels) {
    expect_format ("hostname",
    { "example.com", "localhost", "a-b.example.org", "123.example",
    "xn--nxasmq6b", std::string (63, 'a') + ".com" },
    { "", "-a.com", "a-.com", "a..com", "a_b.com", "example.com.", "has space.com",
    ".com", std::string (64, 'a') + ".com", std::string (254, 'a') });
}

TEST (SchemaFormatTest, UuidIsTheHyphenatedHexForm) {
    expect_format ("uuid",
    { "123e4567-e89b-12d3-a456-426614174000", "123E4567-E89B-12D3-A456-426614174000" },
    { "", "123e4567e89b12d3a456426614174000", "123e4567-e89b-12d3-a456-42661417400",
    "123e4567-e89b-12d3-a456-4266141740000", "123e4567-e89b-12d3-a456-42661417400g",
    "urn:uuid:123e4567-e89b-12d3-a456-426614174000" });
}

TEST (SchemaFormatTest, UriIsAnAbsoluteRfc3986Uri) {
    expect_format ("uri",
    { "http://example.com", "https://example.com/a/b?q=1#frag", "mailto:a@b.co",
    "urn:isbn:0451450523", "http://[::1]:8080/x", "http://example.com/a%20b" },
    { "not a uri", "", "/relative/path", "example.com", "://x", "1http://x",
    "http://exa mple.com", "http://x/%zz", "http://x/%2", "http://x/#a#b",
    "http://x/\"q\"", "http://example.com/\xC3\xA9" });
}

TEST (SchemaFormatTest, Ipv6IsTheRfc4291TextForm) {
    expect_format ("ipv6",
    { "::", "::1", "2001:db8::8a2e:370:7334", "2001:0db8:85a3:0000:0000:8a2e:0370:7334",
    "1:2:3:4:5:6:7::", "::2:3:4:5:6:7:8", "::ffff:192.0.2.1",
    "64:ff9b::192.0.2.33", "1:2:3:4:5:6:1.2.3.4", "FE80::ABCD" },
    { "", "1.2.3.4", ":", ":::", "1:2:3:4:5:6:7", "1:2:3:4:5:6:7:8:9", "1::2::3",
    "1:::2", "12345::", "g::1", ":1::2", "1::2:", "fe80::1%eth0", "::1.2.3", "::256.1.1.1",
    "::01.2.3.4", "1.2.3.4::", ":1.2.3.4", "1:2:3:4:5:6:7:8::", "1:2:3:4:5:6:7::8" });
}

TEST (SchemaFormatTest, AValueThatIsNotAStringIsNotJudgedByAFormat) {
    // `format` applies to strings only, as valijson's own four do.
    for (const char* format : { "email", "uri", "uuid", "hostname", "ipv6" }) {
        EXPECT_TRUE (format_accepts (format, 5)) << format;
        EXPECT_TRUE (format_accepts (format, nullptr)) << format;
        EXPECT_TRUE (format_accepts (format, json::object ())) << format;
    }
}

TEST (SchemaFormatTest, AnUnknownFormatStaysAnAnnotation) {
    // `int64` is what an OpenAPI document writes beside `type: integer`, and
    // `uri-reference` is a real format this table does not claim: neither may
    // start rejecting what it always passed.
    for (const char* format : { "int64", "int32", "binary", "uri-reference", "x-custom" }) {
        EXPECT_TRUE (format_accepts (format, "anything at all")) << format;
        EXPECT_TRUE (format_accepts (format, "")) << format;
    }
    // Names are case-sensitive, as in the specification.
    EXPECT_TRUE (format_accepts ("Email", "not-an-email"));
}

TEST (SchemaFormatTest, TheFormatsValijsonChecksAreReportedOnce) {
    // The extra constraint must not repeat a name valijson owns, or each
    // failure would be counted twice in `failuresTotal`.
    const std::vector<std::pair<std::string, std::string>> refused = { { "date", "2022-13-01" },
        { "ipv4", "999.1.1.1" }, { "hostname", "a_b.com" },
        { "ipv6", "1.2.3.4" }, { "json-pointer", "no-slash" } };
    for (const auto& [format, value] : refused) {
        const auto verdict = format_verdict (format, value);
        EXPECT_FALSE (verdict.valid) << format;
        EXPECT_EQ (verdict.failures_total, 1u) << format;
    }
    EXPECT_TRUE (format_accepts ("ipv4", "10.0.0.1"));
}

// valijson would compile the string with `std::regex`, whose compiler recurses
// per character: this value overflows the stack, wherever the format sits.
TEST (SchemaFormatTest, TheRegexFormatStaysAnAnnotation) {
    EXPECT_TRUE (format_accepts ("regex", "("));
    const auto schema = json::parse (R"({"properties": {"a": {"$ref": "#/definitions/r"}},
        "definitions": {"r": {"type": "string", "format": "regex"}}})");
    const auto verdict = validate_document_against_schema (
    schema, json{ { "a", std::string (200000, '(') } });
    ASSERT_HAS_VALUE (verdict);
    EXPECT_TRUE (verdict->valid);
}

TEST (SchemaFormatTest, AFailureNamesTheFieldAndTheFormat) {
    const auto schema  = json::parse (R"({
        "type": "object",
        "properties": {"contact": {"type": "string", "format": "email"}}
    })");
    const auto verdict = validate_body_against_schema (
    schema, json::object (), json::parse (R"({"contact":"not-an-email"})"));

    ASSERT_FALSE (verdict.valid);
    ASSERT_EQ (verdict.failures.size (), 1u);
    EXPECT_EQ (verdict.failures.front ().path, "/contact");
    EXPECT_EQ (verdict.failures.front ().message, "String should be a valid email address");
}

TEST (SchemaFormatTest, AFormatIsCheckedInsideCombinatorsAndRefs) {
    const auto ref_roots = json::parse (R"({"definitions": {"Id": {"format": "uuid"}}})");
    const auto schema     = json::parse (R"({
        "type": "object",
        "properties": {
            "either": {"anyOf": [{"format": "email"}, {"format": "uuid"}]},
            "ids": {"type": "array", "items": {"$ref": "#/definitions/Id"}}
        }
    })");
    const auto verdict_of = [&] (const char* body) {
        return validate_body_against_schema (schema, ref_roots, json::parse (body));
    };

    EXPECT_TRUE (verdict_of (R"({"either":"a@b.co","ids":["123e4567-e89b-12d3-a456-426614174000"]})")
    .valid);
    EXPECT_TRUE (
    verdict_of (R"({"either":"123e4567-e89b-12d3-a456-426614174000"})").valid);
    EXPECT_FALSE (verdict_of (R"({"either":"neither"})").valid);
    EXPECT_FALSE (
    verdict_of (R"({"ids":["123e4567-e89b-12d3-a456-426614174000","nope"]})").valid);
}

TEST (SchemaFormatTest, AFormatIsNotAnUnevaluatedKeyword) {
    // Every format is either asserted or an annotation the specification
    // allows; neither is a gap the verdict has to disclose.
    const auto schema = json::parse (R"({"properties": {
        "a": {"format": "email"}, "b": {"format": "int64"}, "c": {"format": "uri"}}})");
    EXPECT_TRUE (collect_unevaluated_keywords (schema, json::object ()).empty ());
}

TEST (SchemaFormatTest, AStoredResponseSchemaIsHeldToItsFormats) {
    // The contract path (#628), not only a script's `jsonSchema`.
    const auto index = ResponseSchemaIndex::parse (one_operation_index (json::parse (
    R"({"type":"object","properties":{"email":{"type":"string","format":"email"}}})")));
    ASSERT_HAS_VALUE (index);

    const auto bad =
    index->check (GET_PET, 200, "application/json", R"({"email":"not-an-email"})");
    EXPECT_TRUE (bad.checked);
    EXPECT_FALSE (bad.valid);
    const auto good =
    index->check (GET_PET, 200, "application/json", R"({"email":"a@b.co"})");
    EXPECT_TRUE (good.checked);
    EXPECT_TRUE (good.valid);
}

// ─── Sampled tallies, for a load run (issue #682) ───────────────────────────

namespace {

/// A verdict as one sampled response would produce it.
ValidationVerdict checked_verdict (bool valid) {
    ValidationVerdict verdict;
    verdict.checked = true;
    verdict.valid   = valid;
    if (!valid) {
        verdict.failures       = { SchemaFailure{ "/id", "expected integer" } };
        verdict.failures_total = 1;
    }
    return verdict;
}

ValidationVerdict unchecked_verdict (UncheckedReason reason) {
    ValidationVerdict verdict;
    verdict.reason = reason;
    return verdict;
}

} // namespace

TEST (SampledValidationTest, AllValidSamplesReportNoFailures) {
    SampledValidationTotals totals;
    for (int i = 0; i < 4; ++i) {
        totals.record (checked_verdict (true), "step0", 200);
    }

    EXPECT_EQ (totals.sampled, 4u);
    EXPECT_EQ (totals.checked, 4u);
    EXPECT_EQ (totals.valid, 4u);
    EXPECT_EQ (totals.failed, 0u);
    EXPECT_EQ (totals.failures_total, 0u);
}

TEST (SampledValidationTest, AllInvalidSamplesAreCountedAndExemplified) {
    SampledValidationTotals totals;
    for (int i = 0; i < 3; ++i) {
        totals.record (checked_verdict (false), "step0", 500);
    }

    EXPECT_EQ (totals.checked, 3u);
    EXPECT_EQ (totals.valid, 0u);
    EXPECT_EQ (totals.failed, 3u);
    EXPECT_EQ (totals.failures_total, 3u);
    ASSERT_FALSE (totals.failure_examples.empty ());
    // The example names where and which step, so it reads far from the row it
    // came from.
    EXPECT_EQ (totals.failure_examples.front ().step, "step0");
    EXPECT_EQ (totals.failure_examples.front ().status, 500);
    EXPECT_EQ (totals.failure_examples.front ().path, "/id");
}

TEST (SampledValidationTest, AMixedRunPartitionsCheckedIntoValidAndFailed) {
    SampledValidationTotals totals;
    totals.record (checked_verdict (true), "step0", 200);
    totals.record (checked_verdict (false), "step0", 200);
    totals.record (checked_verdict (true), "step1", 201);

    EXPECT_EQ (totals.sampled, 3u);
    EXPECT_EQ (totals.checked, 3u);
    EXPECT_EQ (totals.valid + totals.failed, totals.checked);
    EXPECT_EQ (totals.valid, 2u);
    EXPECT_EQ (totals.failed, 1u);
}

// The distinction the whole verdict shape exists for, in aggregate: a body no
// JSON Schema can speak about did not break its contract.
//
// Mutation-check: fold the unchecked branch into `failed` and this reddens on
// both counts at once.
TEST (SampledValidationTest, AnUncheckedSampleIsCountedByReasonNotAsAFailure) {
    SampledValidationTotals totals;
    totals.record (checked_verdict (true), "step0", 200);
    totals.record (unchecked_verdict (UncheckedReason::BodyNotJson), "step0", 200);
    totals.record (unchecked_verdict (UncheckedReason::BodyNotJson), "step0", 500);
    totals.record (unchecked_verdict (UncheckedReason::NoSchemaForStatus), "step1", 404);

    EXPECT_EQ (totals.sampled, 4u);
    EXPECT_EQ (totals.checked, 1u);
    EXPECT_EQ (totals.failed, 0u)
    << "a body a schema cannot describe was reported as a contract failure";
    EXPECT_EQ (totals.unchecked_reasons.at ("body_not_json"), 2u);
    EXPECT_EQ (totals.unchecked_reasons.at ("no_schema_for_status"), 1u);
    // The gap between the two is fully explained, never a silent remainder.
    size_t unchecked = 0;
    for (const auto& [reason, count] : totals.unchecked_reasons) {
        (void)reason;
        unchecked += count;
    }
    EXPECT_EQ (totals.checked + unchecked, totals.sampled);
}

// The dialect disclosure, aggregated: a run whose schemas were half-read says
// so by name, and the responses stay counted as the valid ones they were.
TEST (SampledValidationTest, UnevaluatedKeywordsAreDisclosedByNameAcrossSamples) {
    ValidationVerdict verdict = checked_verdict (true);
    verdict.unevaluated_keywords = { { "unevaluatedProperties", 1 }, { "prefixItems", 2 } };

    SampledValidationTotals totals;
    totals.record (verdict, "step0", 200);
    totals.record (verdict, "step0", 200);
    totals.record (checked_verdict (true), "step1", 200);

    EXPECT_EQ (totals.valid, 3u) << "an unevaluated keyword must not unmake a "
                                    "response that passed every check that ran";
    EXPECT_EQ (totals.unevaluated, 2u);
    EXPECT_EQ (totals.unevaluated_keywords.at ("unevaluatedProperties"), 2u);
    EXPECT_EQ (totals.unevaluated_keywords.at ("prefixItems"), 4u);
}

namespace {

/// The step names the payload's `failures` array shows, in order.
std::vector<std::string> payload_failure_steps (const SampledValidationTotals& totals) {
    std::vector<std::string> steps;
    const auto payload = build_sampled_validation_payload (totals);
    for (const auto& entry : payload.at ("failures")) {
        steps.push_back (entry.value ("step", ""));
    }
    return steps;
}

} // namespace

// A single step (or an unnamed one, a single-request load run) still shows the
// whole cap: the first-per-step rule must not shrink the list to one.
TEST (SampledValidationTest, FailureExamplesAreCappedAndTheTotalStaysHonest) {
    SampledValidationTotals totals;
    for (size_t i = 0; i < constants::schema_validation::MAX_FAILURES * 3; ++i) {
        totals.record (checked_verdict (false), "step0", 500);
    }

    EXPECT_EQ (payload_failure_steps (totals).size (),
    constants::schema_validation::MAX_FAILURES);
    // Bounded list, unbounded count - so "10 shown of 30" stays readable.
    EXPECT_EQ (totals.failures_total, constants::schema_validation::MAX_FAILURES * 3);
    EXPECT_EQ (build_sampled_validation_payload (totals)["failuresTotal"].get<size_t> (),
    constants::schema_validation::MAX_FAILURES * 3);
}

TEST (SampledValidationTest, AnUnnamedStepStillFillsTheCap) {
    SampledValidationTotals totals;
    for (size_t i = 0; i < 30; ++i) {
        totals.record (checked_verdict (false), "", 500);
    }

    EXPECT_EQ (payload_failure_steps (totals).size (),
    constants::schema_validation::MAX_FAILURES);
    EXPECT_EQ (totals.failures_total, 30u);
}

// #3038: the first failing step must not use up the list. Six steps each fail
// several times, the first step failing most - a flat cap shows only step0..2.
//
// Mutation-check: restore the flat cap (admit every failure into
// `failure_examples` until it is full) and this reddens.
TEST (SampledValidationTest, FailureExamplesCoverDistinctStepsBeforeRepeatingOne) {
    SampledValidationTotals totals;
    for (int step = 0; step < 6; ++step) {
        for (int hit = 0; hit < 5; ++hit) {
            totals.record (checked_verdict (false), "step" + std::to_string (step), 500);
        }
    }

    const auto steps = payload_failure_steps (totals);
    EXPECT_EQ (steps.size (), constants::schema_validation::MAX_FAILURES);
    const std::set<std::string> distinct (steps.begin (), steps.end ());
    EXPECT_EQ (distinct.size (), 6u)
    << "a failing step was crowded out of the examples";
    // Distinct steps lead, in the order they first failed; repeats follow.
    for (size_t i = 0; i < 6; ++i) {
        EXPECT_EQ (steps.at (i), "step" + std::to_string (i));
    }
    EXPECT_EQ (totals.failures_total, 30u);
}

TEST (SampledValidationTest, MoreFailingStepsThanTheCapStayDistinctAndBounded) {
    SampledValidationTotals totals;
    const size_t cap = constants::schema_validation::MAX_FAILURES;
    for (size_t step = 0; step < cap + 5; ++step) {
        for (int hit = 0; hit < 2; ++hit) {
            totals.record (checked_verdict (false), "step" + std::to_string (step), 500);
        }
    }

    const auto steps = payload_failure_steps (totals);
    EXPECT_EQ (steps.size (), cap);
    EXPECT_EQ (std::set<std::string> (steps.begin (), steps.end ()).size (), cap);
    EXPECT_EQ (totals.failures_total, (cap + 5) * 2);
}

TEST (SampledValidationPayloadTest, APassThatWalkedNothingIsAnEmptyObject) {
    // Empty rather than zeros: the caller drops an empty object from the
    // summary, which is what keeps an unbound run's report free of a block
    // saying nothing failed.
    EXPECT_TRUE (build_sampled_validation_payload (SampledValidationTotals{}).empty ());
}

TEST (SampledValidationPayloadTest, TheDenominatorAndTheTalliesAreAllWritten) {
    SampledValidationTotals totals;
    totals.record (checked_verdict (true), "step0", 200);
    totals.record (checked_verdict (false), "step1", 200);
    totals.record (unchecked_verdict (UncheckedReason::BodyNotJson), "step1", 200);

    const auto node = build_sampled_validation_payload (totals);
    // `sampled` is what tells a reader these figures describe the reservoir and
    // not the run - the one number that must never be inferable-only.
    EXPECT_EQ (node["sampled"].get<size_t> (), 3u);
    EXPECT_EQ (node["checked"].get<size_t> (), 2u);
    EXPECT_EQ (node["valid"].get<size_t> (), 1u);
    EXPECT_EQ (node["failed"].get<size_t> (), 1u);
    EXPECT_EQ (node["unevaluated"].get<size_t> (), 0u);
    EXPECT_EQ (node["uncheckedReasons"]["body_not_json"].get<size_t> (), 1u);
    ASSERT_TRUE (node["failures"].is_array ());
    ASSERT_EQ (node["failures"].size (), 1u);
    EXPECT_EQ (node["failures"][0]["step"].get<std::string> (), "step1");
    EXPECT_EQ (node["failures"][0]["status"].get<int> (), 200);
    EXPECT_EQ (node["failuresTotal"].get<size_t> (), 1u);
    // Absent rather than an empty array: nothing went unread here.
    EXPECT_FALSE (node.contains ("unevaluatedKeywords"));
}

// ─── The hot path stays clear (issue #682) ──────────────────────────────────

/**
 * Validation must never be reachable from a load run's completion path.
 *
 * The load loop refills concurrency per completion, so a schema walk there
 * costs throughput for the whole rest of the run - and it would do so
 * *silently*, as a slightly lower RPS nobody would trace back. That is why the
 * pass is deferred to run end, and why the property is asserted structurally
 * rather than by timing: a shared CI runner cannot measure the difference, so
 * a timing test would either be flaky or prove nothing.
 *
 * The scan asserts it read something first - a guard reading an empty string
 * passes forever.
 */
TEST (SchemaValidationHotPathTest, NoValidationIsReachableFromTheCompletionPath) {
    const std::filesystem::path root =
    std::filesystem::path (VAYU_ENGINE_SOURCE_DIR) / "src";
    ASSERT_TRUE (std::filesystem::exists (root));

    // The files a *load* completion runs through: the strategy's per-completion
    // callback, the scenario executor's virtual-user loop, and the collector
    // each one reports into.
    //
    // `scenario_runner.cpp` is deliberately not among them, and the distinction
    // is the whole point rather than an exemption. It is the **design-mode
    // sequential** runner: one request at a time, nothing refilling concurrency
    // behind it, so there is no completion path to keep clear - which is why
    // #681 can check every step as it runs where #682 must defer. The load-mode
    // scenario executor is `scenario_load.cpp`, and it stays on this list.
    const std::vector<std::string> hot_path = { "load_strategy.cpp",
        "scenario_load.cpp", "metrics_collector.cpp" };

    size_t files_scanned = 0;
    size_t total_bytes   = 0;
    std::vector<std::string> validators;
    std::vector<std::string> offenders;
    for (const auto& entry : std::filesystem::recursive_directory_iterator (root)) {
        if (!entry.is_regular_file () || entry.path ().extension () != ".cpp") {
            continue;
        }
        std::ifstream file (entry.path ());
        std::stringstream buffer;
        buffer << file.rdbuf ();
        const std::string source = buffer.str ();
        ++files_scanned;
        total_bytes += source.size ();

        const std::string name = entry.path ().filename ().string ();
        // The implementation itself is not a call site.
        if (name == "schema_validation.cpp") {
            continue;
        }
        if (source.find ("ResponseSchemaIndex") == std::string::npos) {
            continue;
        }
        validators.push_back (name);
        for (const auto& hot : hot_path) {
            if (name == hot) {
                offenders.push_back (name);
            }
        }
    }

    ASSERT_GT (files_scanned, 10u) << "the scan found no sources to read";
    ASSERT_GT (total_bytes, 1000u) << "the scan read empty files";
    EXPECT_TRUE (offenders.empty ())
    << "response validation reached a file the completion path runs through; "
       "it belongs in the deferred pass at run end";
    // Exactly the three hooks that exist: design mode resolves an index per
    // execution (`specs.cpp`), the load pass parses one at run end
    // (`run_manager.cpp`), and a collection run parses one before its first send
    // (`scenario_runner.cpp`, issue #681). A fourth caller is not wrong on its
    // face - it just has to be looked at, and this is what makes that happen
    // rather than a reviewer noticing. This list is what caught #681's hook and
    // sent someone to decide whether the sequential runner is a hot path; it is
    // not, and the `hot_path` comment above records why.
    std::sort (validators.begin (), validators.end ());
    EXPECT_EQ (validators,
    (std::vector<std::string>{ "run_manager.cpp", "scenario_runner.cpp", "specs.cpp" }));
}

// ─── A `$ref` loop that never reaches a value (#3016) ────────────────────────────
//
// valijson recurses through such a loop until the stack runs out, so the
// refusal has to come before it runs: reaching the next assertion at all is
// the proof the process survived.

namespace {

std::string refusal_of (const std::string& schema_text) {
    const auto refused =
    validate_document_against_schema (json::parse (schema_text), json::object ());
    EXPECT_FALSE (refused.has_value ()) << schema_text;
    return refused.has_value () ? std::string () : refused.error ();
}

} // namespace

TEST (SchemaRefLoopTest, ASchemaThatReferencesItselfIsRefusedNamingTheLoop) {
    const auto reason = refusal_of (
    R"({"$ref":"#/components/schemas/A","components":{"schemas":{"A":{"$ref":"#/components/schemas/A"}}}})");
    EXPECT_NE (reason.find ("refers to itself without describing any value"), std::string::npos)
    << reason;
    EXPECT_NE (reason.find ("#/components/schemas/A -> #/components/schemas/A"),
    std::string::npos)
    << reason;
}

TEST (SchemaRefLoopTest, ALoopThroughTwoSchemasIsRefused) {
    const auto reason = refusal_of (
    R"({"$ref":"#/components/schemas/A","components":{"schemas":{)"
    R"("A":{"$ref":"#/components/schemas/B"},"B":{"$ref":"#/components/schemas/A"}}}})");
    EXPECT_NE (
    reason.find ("#/components/schemas/A -> #/components/schemas/B -> "
                 "#/components/schemas/A"),
    std::string::npos)
    << reason;
}

TEST (SchemaRefLoopTest, ALoopThroughACombinatorIsRefused) {
    for (const char* keyword : { "allOf", "anyOf", "oneOf" }) {
        const std::string schema =
        std::string (R"({"$ref":"#/components/schemas/A","components":{"schemas":{"A":{")") +
        keyword + R"(":[{"$ref":"#/components/schemas/A"}]}}}})";
        EXPECT_NE (refusal_of (schema).find ("without describing any value"), std::string::npos)
        << keyword;
    }
    for (const char* keyword : { "not", "if", "then", "else" }) {
        const std::string schema =
        std::string (R"({"$ref":"#/components/schemas/A","components":{"schemas":{"A":{")") +
        keyword + R"(":{"$ref":"#/components/schemas/A"}}}}})";
        EXPECT_NE (refusal_of (schema).find ("without describing any value"), std::string::npos)
        << keyword;
    }
}

TEST (SchemaRefLoopTest, ARootThatReferencesItselfIsRefused) {
    EXPECT_NE (refusal_of (R"({"$ref":"#"})").find ("# -> #"), std::string::npos);
}

TEST (SchemaRefLoopTest, ALoopThatStepsIntoAPropertyStillValidates) {
    constexpr const char* TREE =
    R"({"$ref":"#/components/schemas/N","components":{"schemas":{"N":{"type":"object",)"
    R"("properties":{"child":{"$ref":"#/components/schemas/N"},"v":{"type":"integer"}}}}}})";
    expect_accepted (TREE, R"({"v":1,"child":{"v":2,"child":{"v":3}}})");
    expect_rejected (TREE, R"({"v":1,"child":{"v":"x"}})");
}

TEST (SchemaRefLoopTest, ALoopThatStepsIntoAnItemStillValidates) {
    constexpr const char* NESTED =
    R"({"$ref":"#/components/schemas/L","components":{"schemas":{"L":{"type":"array",)"
    R"("items":{"anyOf":[{"type":"integer"},{"$ref":"#/components/schemas/L"}]}}}}})";
    expect_accepted (NESTED, "[1,[2,[3]]]");
    expect_rejected (NESTED, R"([1,["x"]])");
}

// #3810: the search used to start at the root only, so a loop reached through a
// child step (`properties`, `items`) was missed and valijson recursed through it
// on the first body that had the child.
TEST (SchemaRefLoopTest, ALoopOnlyAPropertyReachesIsRefused) {
    const auto refused = validate_document_against_schema (
    json::parse (R"({"properties":{"a":{"$ref":"#/definitions/x"}},)"
                 R"("definitions":{"x":{"allOf":[{"$ref":"#/definitions/x"}]}}})"),
    json::parse (R"({"a":1})"));
    ASSERT_FALSE (refused.has_value ());
    EXPECT_NE (
    refused.error ().find ("refers to itself without describing any value"), std::string::npos)
    << refused.error ();
    EXPECT_NE (
    refused.error ().find ("#/definitions/x -> #/definitions/x/allOf/0 -> "
                           "#/definitions/x"),
    std::string::npos)
    << refused.error ();
}

TEST (SchemaRefLoopTest, ALoopOnlyAnItemReachesIsRefused) {
    const auto refused = validate_document_against_schema (
    json::parse (R"({"items":{"$ref":"#/definitions/x"},)"
                 R"("definitions":{"x":{"not":{"$ref":"#/definitions/x"}}}})"),
    json::parse ("[1]"));
    ASSERT_FALSE (refused.has_value ());
    EXPECT_NE (refused.error ().find ("without describing any value"), std::string::npos)
    << refused.error ();
}

TEST (SchemaRefLoopTest, ALoopInTheSharedRootsThatOnlyAPropertyReachesIsFound) {
    // The schema reaches X by `$ref`, X steps into `b`, and only `b` reaches the
    // loop at Y: the walk has to follow a ref into the shared roots to start there.
    const json roots =
    json::parse (R"({"components":{"schemas":{)"
                 R"("X":{"properties":{"b":{"$ref":"#/components/schemas/Y"}}},)"
                 R"("Y":{"anyOf":[{"$ref":"#/components/schemas/Y"}]}}}})");
    const auto loop = find_schema_loop (
    json::parse (R"({"properties":{"a":{"$ref":"#/components/schemas/X"}}})"), roots);
    ASSERT_HAS_VALUE (loop);
    EXPECT_NE (loop->find ("#/components/schemas/Y"), std::string::npos) << *loop;
}

TEST (SchemaRefLoopTest, ALoopingDefinitionNothingReferencesIsFound) {
    const auto loop = find_schema_loop (
    json::parse (R"({"type":"object","definitions":{"x":{"$ref":"#/definitions/x"}}})"),
    json::object ());
    ASSERT_HAS_VALUE (loop);
    EXPECT_EQ (*loop, "#/definitions/x -> #/definitions/x");
}

TEST (SchemaRefLoopTest, ATreeOnlyAPropertyReachesStillValidates) {
    constexpr const char* TREE =
    R"({"properties":{"root":{"$ref":"#/definitions/N"}},"definitions":{"N":{"type":"object",)"
    R"("properties":{"child":{"$ref":"#/definitions/N"},"v":{"type":"integer"}}}}})";
    expect_accepted (TREE, R"({"root":{"v":1,"child":{"v":2,"child":{"v":3}}}})");
    expect_rejected (TREE, R"({"root":{"v":1,"child":{"v":"x"}}})");
}

TEST (SchemaRefLoopTest, ADefinitionTwoPropertiesShareIsNotALoop) {
    // The second start meets a node the first finished: finished is not on the
    // path, so it must not read as a cycle.
    constexpr const char* SHARED =
    R"({"properties":{"a":{"$ref":"#/definitions/S"},"b":{"$ref":"#/definitions/S"}},)"
    R"("definitions":{"S":{"allOf":[{"$ref":"#/definitions/T"}]},"T":{"type":"integer"}}})";
    expect_accepted (SHARED, R"({"a":1,"b":2})");
    expect_rejected (SHARED, R"({"a":1,"b":"x"})");
}

TEST (SchemaRefLoopTest, ARefLoopInABoundSpecLeavesTheResponseUnchecked) {
    const json schema = json::parse (R"({"$ref":"#/components/schemas/A"})");
    const json roots  = json::parse (
    R"({"components":{"schemas":{"A":{"$ref":"#/components/schemas/A"}}}})");
    const auto verdict = validate_body_against_schema (schema, roots, json::object ());
    EXPECT_FALSE (verdict.checked);
    ASSERT_HAS_VALUE (verdict.reason);
    EXPECT_EQ (*verdict.reason, UncheckedReason::NoIndex);
}

// ─── A parent that failed because a child did is not a second problem (#3033) ─

TEST (StructuralWrapperTest, ThirtyBadArrayItemsAreThirtyProblems) {
    const json schema = json::parse (R"({
        "type": "array",
        "items": {"type": "object", "properties": {"id": {"type": "integer"}}}
    })");
    json body         = json::array ();
    for (int i = 0; i < 30; ++i) {
        body.push_back (json{ { "id", "x" } });
    }

    const auto verdict = validate_body_against_schema (schema, json::object (), body);

    EXPECT_EQ (verdict.failures_total, 30u);
    ASSERT_EQ (verdict.failures.size (), constants::schema_validation::MAX_FAILURES);
    for (const auto& failure : verdict.failures) {
        EXPECT_NE (failure.path, "") << failure.message;
    }
}

TEST (StructuralWrapperTest, AnAllOfBranchThatFailsIsOneProblem) {
    const auto verdict =
    judge (R"({"allOf": [{"required": ["a"]}, {"required": ["b"]}]})", "{}");

    EXPECT_EQ (verdict.failures_total, 1u);
    EXPECT_EQ (verdict.failures.size (), 1u);
}

// One case per wrapper valijson writes around a failing child. Each is one
// problem, so a prefix valijson rewords (or this list loses) shows up as the
// count doubling for that keyword, named in the failure.
TEST (StructuralWrapperTest, EveryValijsonWrapperIsDroppedAndItsLeafIsKept) {
    struct Case {
        const char* keyword;
        const char* schema;
        const char* body;
    };
    const std::vector<Case> cases{
        { "items", R"({"items": {"type": "integer"}})", R"(["x"])" },
        { "items (tuple)", R"({"items": [{"type": "integer"}]})", R"(["x"])" },
        { "additionalItems", R"({"items": [{"type": "integer"}], "additionalItems": {"type": "integer"}})",
        R"([1, "x"])" },
        { "allOf", R"({"allOf": [{"type": "integer"}]})", R"("x")" },
        { "properties", R"({"properties": {"a": {"type": "integer"}}})", R"({"a": "x"})" },
        { "patternProperties",
        R"({"patternProperties": {"^a": {"type": "integer"}}})", R"({"ab": "x"})" },
        { "additionalProperties",
        R"({"additionalProperties": {"type": "integer"}})", R"({"a": "x"})" },
        { "dependencies", R"({"dependencies": {"a": {"required": ["b"]}}})", R"({"a": 1})" },
    };

    for (const auto& c : cases) {
        const auto verdict = judge (c.schema, c.body);
        EXPECT_EQ (verdict.failures_total, 1u) << c.keyword;
        ASSERT_EQ (verdict.failures.size (), 1u) << c.keyword;
        EXPECT_EQ (
        verdict.failures.front ().message.find ("Failed to validate"), std::string::npos)
        << c.keyword << ": " << verdict.failures.front ().message;
    }
}

// ─── A response failure is worded for a body (#3037) ────────────────────────
//
// The wording was written for an element's settings form; a response contract
// has no "setting" and no "element" to name.

namespace {

/// The one failure `body` draws against `schema`, so a case that grows a second
/// reads as a failure of its own instead of picking the first by luck.
SchemaFailure only_failure (const char* schema, const char* body) {
    const auto verdict = validate_body_against_schema (
    json::parse (schema), json::object (), json::parse (body));
    EXPECT_EQ (verdict.failures.size (), 1u) << schema << " vs " << body;
    return verdict.failures.empty () ? SchemaFailure{} : verdict.failures.front ();
}

} // namespace

TEST (ResponseFailureWordingTest, AnUnexpectedPropertyIsNamedAtItsOwnPath) {
    const auto failure = only_failure (R"({
        "type": "object",
        "properties": {"o": {"type": "object", "properties": {"a": {"type": "string"}},
                              "additionalProperties": false}}
    })",
    R"({"o": {"a": "x", "z": 1}})");

    EXPECT_EQ (failure.path, "/o/z");
    EXPECT_EQ (failure.message, "unexpected property 'z'");
}

TEST (ResponseFailureWordingTest, AnUnexpectedPropertyAtTheRootIsAtTheRootsChild) {
    const auto failure = only_failure (
    R"({"type": "object", "properties": {"a": {}}, "additionalProperties": false})",
    R"({"a": 1, "z": 1})");

    EXPECT_EQ (failure.path, "/z");
    EXPECT_EQ (failure.message, "unexpected property 'z'");
}

TEST (ResponseFailureWordingTest, AnUnexpectedPropertyPathEscapesItsName) {
    const auto failure = only_failure (
    R"({"type": "object", "additionalProperties": false})", R"({"a/b~c": 1})");

    EXPECT_EQ (failure.path, "/a~1b~0c");
}

TEST (ResponseFailureWordingTest, ABadEnumAtTheRootNamesTheBodyAndNotAValue) {
    const auto failure = only_failure (R"({"enum": ["a", "b"]})", R"("c")");

    EXPECT_EQ (failure.path, "");
    EXPECT_EQ (failure.message, "The response body must be one of [a, b]");
}

TEST (ResponseFailureWordingTest, ABadEnumBelowTheRootNamesItsFieldAndPath) {
    const auto failure = only_failure (
    R"({"type": "object", "properties": {"status": {"enum": ["a", "b"]}}})", R"({"status": "c"})");

    EXPECT_EQ (failure.path, "/status");
    EXPECT_EQ (failure.message, "'status' must be one of [a, b]");
}

TEST (ResponseFailureWordingTest, ANonIntegerIsNotAskedToBeAMerelyNumber) {
    const auto failure = only_failure (
    R"({"type": "object", "properties": {"a": {"type": "integer"}}})", R"({"a": 1.5})");

    EXPECT_EQ (failure.path, "/a");
    EXPECT_EQ (failure.message, "'a' must be an integer");
}

TEST (ResponseFailureWordingTest, ANumberTypeStillReadsAsANumber) {
    const auto failure = only_failure (
    R"({"type": "object", "properties": {"a": {"type": "number"}}})", R"({"a": "x"})");

    EXPECT_EQ (failure.message, "'a' must be a number");
}

TEST (ResponseFailureWordingTest, ANullTypeIsNotAnObject) {
    const auto failure = only_failure (
    R"({"type": "object", "properties": {"a": {"type": "null"}}})", R"({"a": 1})");

    EXPECT_EQ (failure.path, "/a");
    EXPECT_EQ (failure.message, "'a' must be null");
}

TEST (ResponseFailureWordingTest, NoBodyFailureNamesASettingOrAnElement) {
    struct Case {
        const char* schema;
        const char* body;
    };
    const std::vector<Case> cases{
        { R"({"properties": {"a": {}}, "additionalProperties": false})", R"({"z": 1})" },
        { R"({"enum": ["a"]})", R"("b")" },
        { R"({"properties": {"a": {"type": "integer"}}})", R"({"a": 1.5})" },
        { R"({"properties": {"a": {"type": "null"}}})", R"({"a": 1})" },
        { R"({"required": ["a"]})", R"({})" },
        { R"({"properties": {"a": {"minimum": 3}}})", R"({"a": 1})" },
        { R"({"properties": {"a": {"pattern": "^x$"}}})", R"({"a": "y"})" },
        { R"({"properties": {"a": {"maxLength": 1}}})", R"({"a": "yy"})" },
    };
    for (const auto& c : cases) {
        const auto failure = only_failure (c.schema, c.body);
        EXPECT_EQ (failure.message.find ("setting"), std::string::npos)
        << failure.message;
        EXPECT_EQ (failure.message.find ("element"), std::string::npos)
        << failure.message;
    }
}

TEST (UnexpectedPropertyNameTest, NamesOnlyTheAdditionalPropertiesFailure) {
    EXPECT_EQ (
    unexpected_property_name ("Object contains a property that could not be "
                              "validated using 'properties' or "
                              "'additionalProperties' constraints: 'z'."),
    "z");
    EXPECT_FALSE (
    unexpected_property_name ("Value type not permitted by 'type' constraint.").has_value ());
}

// The element-config side keeps its own words through the default argument.
TEST (SchemaErrorContextTest, TheDefaultContextIsTheSettingsVocabulary) {
    const json schema = { { "type", "object" },
        { "properties", { { "in", { { "type", "array" } } } } } };
    const std::string description =
    "Object contains a property that could not be "
    "validated using 'properties' or "
    "'additionalProperties' constraints: 'z'.";
    EXPECT_EQ (humanize_schema_error (schema, description, ""),
    "'z' is not a setting this element has. Settings: in");
    EXPECT_EQ (humanize_schema_error (schema, description, "", SchemaErrorContext::ResponseBody),
    "unexpected property 'z'");
}
