extends RefCounted
## Play the reviewed body and prop as one animation. A second IK pass would
## deform this baked pose and move the fingers away from their reviewed positions.
const BANK := "res://assets/animations/diandian_equipped/"
const MODELS := "res://web/motion-labs/diandian-classic-motion-lab/assets/weapons/"
const LIBRARY := "equipped"

var config: Dictionary
var selected_weapon := ""
var labels := {}
var skeleton: Skeleton3D
var player: AnimationPlayer
var socket: BoneAttachment3D
var prop: Node3D

func configure(target: Skeleton3D, animation_player: AnimationPlayer) -> void:
	skeleton = target
	player = animation_player
	var catalog: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(BANK + "catalog.json"))
	config = {"weapons": catalog}
	for item in catalog.values():
		for action in item.actions:
			labels[action] = item.actions[action].label
	socket = BoneAttachment3D.new()
	socket.name = "ReviewedRightHand"
	skeleton.add_child(socket)
	socket.bone_name = "mixamorig_RightHand"

func select_weapon(id: String) -> String:
	var first := "RifleIdle"
	var item: Dictionary = config.weapons[id]
	if item.actions.has("PistolIdle"):
		first = "PistolIdle"
	elif item.actions.has("QJZ89Idle"):
		first = "QJZ89Idle"
	if id == selected_weapon:
		return first
	var model := load_scene(MODELS + id + ".glb")
	if model == null:
		return ""
	var pose_nodes := load_scene(BANK + id + ".glb", 120.0)
	if pose_nodes == null:
		model.free()
		return ""
	player.stop()
	if player.has_animation_library(LIBRARY):
		player.remove_animation_library(LIBRARY)
	if is_instance_valid(prop):
		prop.free()
	prop = Node3D.new()
	prop.name = "ReviewedProp"
	socket.add_child(prop)
	prop.add_child(model)
	var source: AnimationPlayer = pose_nodes.find_children("*", "AnimationPlayer", true, false)[0]
	var library := AnimationLibrary.new()
	var root := player.get_node(player.root_node)
	var skel_path := str(root.get_path_to(skeleton))
	var prop_path := str(root.get_path_to(prop))
	var paths := {"ReviewedProp": prop_path}
	for index in item.parts.size():
		var part := model.find_child(str(item.parts[index]), true, false)
		if part != null:
			paths["ReviewedPart" + str(index)] = str(root.get_path_to(part))
	for action in item.actions:
		var clip: Animation = source.get_animation(action).duplicate()
		var authored := {}
		for index in range(clip.get_track_count() - 1, -1, -1):
			var src := clip.track_get_path(index)
			var node := str(src.get_concatenated_names()).get_file()
			if paths.has(node):
				clip.track_set_path(index, NodePath(paths[node]))
			elif skeleton.find_bone(node) >= 0:
				clip.track_set_path(index, NodePath(skel_path + ":" + node))
				if clip.track_get_type(index) == Animation.TYPE_ROTATION_3D:
					authored[node] = true
			else:
				clip.remove_track(index)
		# The glTF importer may omit a constant bind rotation.
		for index in skeleton.get_bone_count():
			var node := str(skeleton.get_bone_name(index))
			if node.begins_with("mixamorig_") and not authored.has(node):
				var track := clip.add_track(Animation.TYPE_ROTATION_3D)
				clip.track_set_path(track, NodePath(skel_path + ":" + node))
				clip.rotation_track_insert_key(track, 0, skeleton.get_bone_rest(index).basis.get_rotation_quaternion())
		clip.length = item.actions[action].duration
		clip.loop_mode = Animation.LOOP_LINEAR if item.actions[action].loop else Animation.LOOP_NONE
		var visible_track := clip.add_track(Animation.TYPE_VALUE)
		clip.track_set_path(visible_track, NodePath(prop_path + ":visible"))
		clip.value_track_set_update_mode(visible_track, Animation.UPDATE_DISCRETE)
		clip.track_insert_key(visible_track, 0, action != "RocketDraw")
		if action == "RocketDraw":
			clip.track_insert_key(visible_track, 0.12, true)
		elif action == "RocketDiscard":
			clip.track_insert_key(visible_track, 0.34, false)
		library.add_animation(action, clip)
	player.add_animation_library(LIBRARY, library)
	pose_nodes.free()
	selected_weapon = id
	return first

func load_scene(path: String, sample_rate := 30.0) -> Node3D:
	var document := GLTFDocument.new()
	var state := GLTFState.new()
	if document.append_from_file(path, state) != OK:
		push_error("Cannot open reviewed animation asset " + path)
		return null
	return document.generate_scene(state, sample_rate)

func has_action(action: String) -> bool:
	return config.weapons[selected_weapon].actions.has(action)

func clip_for(action: String) -> String:
	return LIBRARY + "/" + action if has_action(action) else action

func set_motion(action: String) -> void:
	if prop != null:
		prop.visible = has_action(action) and action != "RocketDraw"
