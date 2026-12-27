#include "../LR2/song_hash_deduper.h"

#include <chrono>
#include <cstdio>
#include <stdexcept>
#include <string>
#include <vector>

using Clock = std::chrono::steady_clock;

static std::vector<std::string> makeHashes(size_t count) {
	std::vector<std::string> values;
	values.reserve(count);
	for (size_t i = 0; i < count; ++i) {
		char value[40];
		std::snprintf(value, sizeof(value), "%032zx", i);
		values.emplace_back(value);
	}
	return values;
}

static std::pair<size_t, double> baselineLinear(const std::vector<std::string>& values) {
	std::vector<std::string> accepted;
	accepted.reserve(values.size());
	const auto start = Clock::now();
	for (const auto& value : values) {
		bool unique = true;
		for (const auto& prior : accepted) {
			if (value == prior) { unique = false; break; }
		}
		if (unique) accepted.push_back(value);
	}
	return {accepted.size(), std::chrono::duration<double, std::milli>(Clock::now() - start).count()};
}

static std::pair<size_t, double> candidateIndexed(const std::vector<std::string>& values) {
	openlr2::SongHashDeduper accepted;
	const auto start = Clock::now();
	for (const auto& value : values) if (!accepted.contains(value)) accepted.append(value);
	return {accepted.size(), std::chrono::duration<double, std::milli>(Clock::now() - start).count()};
}

static void checkTrimSemantics() {
	openlr2::SongHashDeduper indexed;
	std::vector<std::string> linear;
	const std::vector<std::string> rows = {"a", "b", "c", "b", "d", "c", "e", "e", "f"};
	for (size_t row = 0; row < rows.size(); ++row) {
		if (row == 5) { linear.resize(2); indexed.truncate(2); }
		bool exists = false;
		for (const auto& item : linear) if (item == rows[row]) { exists = true; break; }
		if (exists != indexed.contains(rows[row])) throw std::runtime_error("active duplicate membership changed");
		if (!exists) {
			linear.push_back(rows[row]);
			if (!indexed.append(rows[row])) throw std::runtime_error("unique row was rejected");
		}
		if (linear.size() != indexed.size()) throw std::runtime_error("trimmed duplicate membership changed");
		for (const auto& item : linear) if (!indexed.contains(item)) throw std::runtime_error("trimmed active hash missing");
	}
	// Mirrors the native difficulty replacement regression: an earlier 7K
	// difficulty-1 chart A is replaced by difficulty-2 chart B. A later path to
	// the same bytes/hash as A is eligible because A is no longer in the active
	// output prefix; another B remains a duplicate of the retained row.
	linear.clear();
	indexed.truncate(0);
	if (indexed.contains("hash-A")) throw std::runtime_error("empty list retained a removed hash");
	linear.push_back("hash-A"); indexed.append("hash-A"); // folder 1, 7K diff 1
	linear.resize(0); indexed.truncate(0);                    // 7K diff 2 replaces diff 1
	linear.push_back("hash-B"); indexed.append("hash-B"); // folder 1, 7K diff 2
	if (indexed.contains("hash-A")) throw std::runtime_error("replaced difficulty hash still active");
	if (indexed.contains("hash-A")) throw std::runtime_error("later folder duplicate was incorrectly hidden");
	linear.push_back("hash-A");
	if (!indexed.append("hash-A")) throw std::runtime_error("later-folder A should remain eligible");
	if (!indexed.contains("hash-B")) throw std::runtime_error("retained difficulty hash is missing");
	if (indexed.append("hash-B")) throw std::runtime_error("duplicate of retained B was accepted");
	if (linear != std::vector<std::string>{"hash-B", "hash-A"}) throw std::runtime_error("difficulty parity row order changed");
}

int main() {
	checkTrimSemantics();
	for (const size_t count : {10000u, 50000u}) {
		const auto values = makeHashes(count);
		const auto [baselineCount, baselineMs] = baselineLinear(values);
		const auto [indexedCount, indexedMs] = candidateIndexed(values);
		if (baselineCount != indexedCount || indexedCount != count) return 2;
		std::printf("rows=%zu accepted=%zu baseline_linear_ms=%.1f candidate_indexed_ms=%.1f speedup=%.1fx\n",
			count, indexedCount, baselineMs, indexedMs, baselineMs / indexedMs);
	}
	return 0;
}
