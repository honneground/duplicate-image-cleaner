import unittest, tempfile, time, threading
from PIL import Image
from app import *

class Tests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.qt=application()

    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.base=Path(self.tmp.name).resolve()
        self.a,self.b,self.c=[self.base/n for n in ('source','target','destination')]
        for p in [self.a,self.b,self.c]:p.mkdir()
        self.roots=[(self.a,False),(self.b,False)]
        self.im=Image.new('RGB',(20,12),(12,34,56))
        self.args=(threading.Event(),lambda *a:None)

    def scan(self):
        return scan(self.roots,*self.args)

    def test_pixels(self):
        self.im.save(self.a/'1.png')
        self.im.save(self.b/'1.bmp')
        self.im.putpixel((2,2),(12,34,57))
        self.im.save(self.a/'3.png')
        (self.a/'bad.jpg').write_bytes(b'bad')
        g,e,n=self.scan()
        self.assertEqual((len(g),len(e),n),(1,1,4),e)
        self.assertEqual(len(g[0]),2)

    def test_orientation(self):
        self.im.putpixel((2,2),(120,34,57))
        ex=Image.Exif()
        ex[274]=6
        self.im.save(self.a/'a.png',exif=ex)
        self.im.transpose(Image.Transpose.ROTATE_270).save(self.b/'b.png')
        g,e,n=self.scan()
        self.assertEqual(len(g),1,e)

    def test_animation(self):
        for ext in ['gif','webp','png']:
            with self.subTest(ext=ext):
                for p,color in [(self.a,'blue'),(self.b,'red')]:
                    self.im.save(p/('anim.'+ext),save_all=True,append_images=[Image.new('RGB',self.im.size,color)],duration=100,loop=0)
                g,e,n=self.scan()
                self.assertFalse(g,(g,e))
                self.assertFalse(e,e)
                for p in [self.a,self.b]:(p/('anim.'+ext)).unlink()

    def test_safe(self):
        self.im.save(self.a/'42.jpg')
        d=self.b/'sub'
        d.mkdir()
        self.im.save(d/'24.jpg')
        self.roots[0]=(self.a,True)
        groups,e,n=self.scan()
        g=groups[0]
        chosen=selection(g,0)
        self.assertEqual({x.path.name for x in chosen},{'24.jpg'})
        with self.assertRaises(ValueError):cleanup(groups,set(g),self.roots,self.c,True,*self.args)
        (self.c/'24.jpg').write_bytes(b'old')
        self.assertEqual(cleanup(groups,chosen,self.roots,self.c,True,*self.args),(1,[]))
        self.assertTrue((self.a/'42.jpg').exists())
        self.assertFalse(d.exists())
        self.assertTrue((self.c/'24 (1).jpg').exists())
        self.assertEqual((self.c/'24.jpg').read_bytes(),b'old')

    def test_changed(self):
        for name in ['2.png','10.png']:self.im.save(self.a/name)
        groups,e,n=self.scan()
        g=groups[0]
        self.assertEqual(g[0].path.name,'2.png')
        self.assertEqual(selection(g,1),{g[0]})
        self.im.putpixel((0,0),(1,2,3))
        self.im.save(g[0].path)
        self.assertEqual(cleanup(groups,selection(g,0),self.roots,self.c,False,*self.args)[0],0)
        self.assertTrue(g[1].path.exists())

    def test_precision(self):
        for directory,value in [(self.a,256),(self.b,257)]:
            Image.new("I;16",(8,8),value).save(directory/"precision.png")
        g,e,n=self.scan()
        self.assertFalse(e,e)
        self.assertFalse(g)

    def test_cancel_and_overlap(self):
        self.args[0].set()
        with self.assertRaises(Cancelled):self.scan()
        with self.assertRaises(ValueError):validate(self.roots+[(self.base,False)])

    def test_matching_animations(self):
        for directory in (self.a,self.b):
            self.im.save(directory/"movie.png",save_all=True,append_images=[Image.new("RGB",self.im.size,"red")],duration=100)
        g,e,n=self.scan()
        self.assertEqual(len(g),1,e)

    def test_reference_only(self):
        self.roots[0]=(self.a,True)
        for name in ["1.png","2.png"]:self.im.save(self.b/name)
        self.assertFalse(self.scan()[0])

    def test_trash_failure(self):
        from unittest.mock import patch
        for name in ["1.png","2.png"]:self.im.save(self.b/name)
        g,e,n=self.scan()
        with patch("engine.QFile") as file:
            file.return_value.moveToTrash.return_value=False
            moved,issues=cleanup(g,selection(g[0],0),self.roots,None,False,*self.args)
        self.assertEqual((moved,len(issues)),(0,1))
        self.assertTrue(all(x.path.exists() for x in g[0]))

    def test_theme_and_modes(self):
        w=Window()
        for scheme in [Qt.ColorScheme.Dark,Qt.ColorScheme.Light]:
            theme(self.qt,scheme)
            self.assertEqual(self.qt.property("dark"),scheme==Qt.ColorScheme.Dark)
        theme(self.qt,self.qt.styleHints().colorScheme())
        w.selectMode(1)
        w.addPath(self.a,True)
        self.assertFalse(w.next.isEnabled())
        w.addPath(self.b,False)
        self.assertTrue(w.next.isEnabled())
        w.close()

    def test_ui(self):
        for name in ['24.jpg','42.jpg']:self.im.save(self.a/name)
        w=Window()
        w.roots=self.roots
        w.refresh()
        w.show()
        w.start()
        def wait():
            start=time.monotonic()
            while w.job or w.thumb:
                self.qt.processEvents()
                time.sleep(.01)
                self.assertLess(time.monotonic()-start,30)
        wait()
        self.assertEqual({x.path.name for x in w.chosen},{'42.jpg'})
        self.assertFalse(w.picture.pixmap().isNull(),w.picture.text())
        w.tree.topLevelItem(0).child(0).setCheckState(0,Qt.CheckState.Checked)
        self.assertEqual(len(w.chosen),1)
        w.tree.setCurrentItem(w.tree.topLevelItem(0).child(1))
        w.keepOne()
        self.assertEqual({x.path.name for x in w.chosen},{"24.jpg"})
        w.restore()
        self.assertEqual({x.path.name for x in w.chosen},{"42.jpg"})
        w.filter.setText("absent")
        self.assertTrue(w.tree.topLevelItem(0).isHidden())
        self.assertEqual(len(w.chosen),1)
        w.filter.setText("24.jpg")
        self.assertFalse(w.tree.topLevelItem(0).isHidden())
        w.rule.setCurrentIndex(1)
        w.apply()
        wait()
        self.assertEqual({x.path.name for x in w.chosen},{'24.jpg'})
        w.close()

if __name__=='__main__':
    unittest.main()
