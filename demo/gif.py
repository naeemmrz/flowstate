from PIL import Image; import glob
fr=[Image.open(f).convert('P',palette=Image.ADAPTIVE,colors=128).resize((960,570)) for f in sorted(glob.glob('demo/out/frames/*.png'))]
fr[0].save('demo/flowstate-demo.gif',save_all=True,append_images=fr[1:],duration=900,loop=0,optimize=True)
