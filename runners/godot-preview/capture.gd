extends Node

var frames: String
var marker: String
var frame_size: Vector2i
var startup_frames := 3
var next_capture := 0
var still_saved := false

func _ready() -> void:
	frames = OS.get_environment("REPOGRAPH_FRAME_DIR")
	marker = OS.get_environment("REPOGRAPH_FRAME_MARKER")
	if frames.is_empty():
		return
	var dimensions := OS.get_environment("REPOGRAPH_FRAME_SIZE").split("x")
	frame_size = Vector2i(dimensions[0].to_int(), dimensions[1].to_int())
	RenderingServer.frame_post_draw.connect(_capture_frame)

func _capture_frame() -> void:
	if get_tree().current_scene == null or Time.get_ticks_msec() < next_capture:
		return
	if startup_frames > 1:
		startup_frames -= 1
		return
	var image := get_tree().root.get_texture().get_image()
	if image == null or image.is_empty():
		return
	if image.get_size() != frame_size:
		image.resize(frame_size.x, frame_size.y, Image.INTERPOLATE_BILINEAR)
	if not still_saved:
		if _save(image, "still") != OK:
			push_error("無法儲存場景定格畫面。")
			RenderingServer.frame_post_draw.disconnect(_capture_frame)
			get_tree().quit(1)
			return
		still_saved = true
		print(marker)
	if _save(image, "live") != OK:
		push_error("無法儲存場景即時畫面。")
		RenderingServer.frame_post_draw.disconnect(_capture_frame)
		get_tree().quit(1)
	next_capture = Time.get_ticks_msec() + 100

func _save(image: Image, name: String) -> Error:
	var file := frames.path_join(name + ".jpg")
	var temp := file + ".tmp"
	var result := image.save_jpg(temp)
	if result != OK:
		return result
	return DirAccess.rename_absolute(temp, file)
