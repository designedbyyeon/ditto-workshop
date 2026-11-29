# Blender: book modeling.blend -> site/assets/book.glb
# usage: blender -b "book modeling.blend" --python tools/export_model.py -- <out.glb>
import bpy, sys, mathutils
out = sys.argv[sys.argv.index('--')+1]
o = bpy.data.objects['Cube']
me = o.data
def mat(name, col):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.diffuse_color = col
    m.use_nodes = True
    m.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = col
    return m
cover = mat('Cover', (0.1,0.4,0.15,1)); pages = mat('Pages', (0.95,0.93,0.88,1))
me.materials.clear(); me.materials.append(cover); me.materials.append(pages)
n=0
for p in me.polygons:
    vs=[me.vertices[i].co for i in p.vertices]
    is_page = all(abs(v.z) <= 15.65 for v in vs) and p.center.x > -128
    p.material_index = 1 if is_page else 0
    n += is_page
print("PAGE FACES", n)
for s in bpy.data.objects:
    s.select_set(s == o)
bpy.context.view_layer.objects.active = o
bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', use_selection=True,
    export_yup=False, export_apply=True, export_normals=True, export_texcoords=True,
    export_materials='EXPORT', export_cameras=False, export_lights=False)
if len(sys.argv) > sys.argv.index('--')+2:
    sc=bpy.context.scene; sc.render.engine='BLENDER_WORKBENCH'
    sc.display.shading.color_type='MATERIAL'
    cam=bpy.data.objects['Camera']; cam.data.clip_end=5000
    for nm,loc in [('m1',(450,-500,350)),('m2',(-600,300,250))]:
        cam.location=loc; cam.rotation_euler=(mathutils.Vector((0,0,0))-cam.location).to_track_quat('-Z','Y').to_euler()
        sc.render.filepath=sys.argv[-1]+'/'+nm+'.png'; bpy.ops.render.render(write_still=True)
