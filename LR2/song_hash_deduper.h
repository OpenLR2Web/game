#pragma once

#include <cstddef>
#include <functional>
#include <string>
#include <string_view>
#include <unordered_set>
#include <vector>

namespace openlr2 {

// Tracks only hashes currently present in SONGSELECT's output prefix. The
// loader can trim that prefix when applying key/difficulty filters, so this
// keeps the same membership semantics as scanning prevList[0..count).
class SongHashDeduper {
	struct TransparentHash {
		using is_transparent = void;
		size_t operator()(std::string_view value) const noexcept {
			return std::hash<std::string_view>{}(value);
		}
	};

	using Set = std::unordered_set<std::string, TransparentHash, std::equal_to<>>;
	Set hashes_;
	std::vector<const std::string*> insertionOrder_;

public:
	bool contains(std::string_view hash) const {
		return hashes_.find(hash) != hashes_.end();
	}

	bool append(std::string_view hash) {
		auto [it, inserted] = hashes_.emplace(hash);
		if (!inserted) return false;
		insertionOrder_.push_back(&*it);
		return true;
	}

	void truncate(size_t count) {
		while (insertionOrder_.size() > count) {
			hashes_.erase(*insertionOrder_.back());
			insertionOrder_.pop_back();
		}
	}

	size_t size() const { return insertionOrder_.size(); }
};

} // namespace openlr2
