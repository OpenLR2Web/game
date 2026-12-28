#pragma once

#include <algorithm>
#include <cctype>
#include <string>
#include <string_view>

// Keep native BGA transparency setup in step with MovieMimeForPath in
// dxlib_web.cpp. LR2 BMS filenames commonly use uppercase extensions.
inline bool IsWebMoviePath(std::string_view fileName)
{
	const auto dot = fileName.find_last_of('.');
	if (dot == std::string_view::npos) return false;
	std::string ext(fileName.substr(dot));
	std::transform(ext.begin(), ext.end(), ext.begin(), [](unsigned char c) {
		return static_cast<char>(std::tolower(c));
	});
	return ext == ".mp4" || ext == ".m4v" || ext == ".webm" || ext == ".ogv" ||
		ext == ".ogg" || ext == ".mov" || ext == ".mpg" || ext == ".mpeg" ||
		ext == ".mpe" || ext == ".avi" || ext == ".mkv" || ext == ".asf" ||
		ext == ".wmv";
}
