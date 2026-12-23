import sys, threading, time
from datetime import datetime
from PyQt6.QtCore import Qt,QThread,pyqtSignal,QUrl
from PyQt6.QtGui import QPixmap,QDesktopServices,QFont,QIcon
from PyQt6.QtWidgets import *
from engine import *

def size(n):
    for unit in ["B","KB","MB","GB","TB"]:
        if n<1024: return f"{n:,.0f} B" if unit=="B" else f"{n:,.1f} {unit}"
        n/=1024
    return f"{n:.1f} PB"

def date(t):
    return datetime.fromtimestamp(t).strftime("%b %d, %Y  %H:%M")

def button(title,fn,style=""):
    b=QPushButton(title)
    b.setObjectName(style)
    b.clicked.connect(lambda:fn())
    b.setCursor(Qt.CursorShape.PointingHandCursor)
    return b

def row(*widgets):
    l=QHBoxLayout()
    for w in widgets:
        if w is None:l.addStretch()
        else:l.addWidget(w)
    return l

def label(text,style=""):
    w=QLabel(text)
    w.setTextFormat(Qt.TextFormat.PlainText)
    w.setObjectName(style)
    return w

class Worker(QThread):
    progress=pyqtSignal(int,int,str)
    def __init__(self,fn,args):
        super().__init__()
        self.fn,self.args,self.stop,self.error,self.result=fn,args,threading.Event(),None,None
        self.last=0
    def report(self,i,total,msg):
        if time.monotonic()-self.last>.07 or i==total:
            self.progress.emit(i,total,msg)
            self.last=time.monotonic()
    def run(self):
        try:self.result=self.fn(*self.args,self.stop,self.report)
        except Cancelled: self.error="Scan cancelled"
        except Exception as e:self.error=str(e)

class Window(QWidget):
    def __init__(self):
        super().__init__()
        self.setMinimumSize(970,620)
        self.setWindowTitle("Duplicate Image Cleaner")
        self.resize(1180,740)
        self.roots=[]
        self.groups=[]
        self.chosen=set()
        self.errors=[]
        self.job=None
        self.thumb=None
        self.pending=None
        self.page=QVBoxLayout(self)
        self.page.setContentsMargins(24,20,24,20)
        self.page.setSpacing(14)
        self.log=button("Activity",self.logs)
        self.log.setFocusPolicy(Qt.FocusPolicy.ClickFocus)
        self.page.addLayout(row(Artwork(True),label("Duplicate Image Cleaner","title"),None,self.log))
        self.stack=QStackedWidget()
        self.page.addWidget(self.stack,1)
        setup=QWidget()
        self.stack.addWidget(setup)
        l=QVBoxLayout(setup)
        l.setContentsMargins(0,8,0,0)
        l.setSpacing(16)
        self.mode=QComboBox()
        self.mode.addItems(["Find duplicates","Compare folders"])
        self.modes=[]
        modes=QHBoxLayout()
        modes.setSpacing(5)
        for i,title in enumerate(["Find duplicates","Compare folders"]):
            b=button(title,lambda k=i:self.selectMode(k),"segment")
            b.setCheckable(True)
            self.modes.append(b)
            modes.addWidget(b)
        self.heading=label("Choose folders","display")
        top=row(self.heading,None)
        top.addLayout(modes)
        l.addLayout(top)
        self.hint=label("","sub")
        self.hint.setWordWrap(True)
        l.addWidget(self.hint)
        self.sources=QListWidget()
        self.sources.setAlternatingRowColors(True)
        self.sources.currentRowChanged.connect(self.controls)
        self.empty=QFrame()
        self.empty.setObjectName("hero")
        center=QVBoxLayout(self.empty)
        center.addStretch()
        center.addLayout(row(None,Artwork(False),None))
        self.prompt=label("","big")
        self.explain=label("","sub")
        for text in (self.prompt,self.explain):
            text.setAlignment(Qt.AlignmentFlag.AlignCenter)
            center.addWidget(text)
        center.addSpacing(14)
        self.first=button("Choose folder",lambda:self.choose(False),"primary")
        self.firstRef=button("Add protected library",lambda:self.choose(True))
        center.addLayout(row(None,self.first,self.firstRef,None))
        center.addStretch()
        l.addWidget(self.empty,1)
        l.addWidget(self.sources,1)
        self.setAcceptDrops(True)
        self.add=button("+ Add folder",lambda:self.choose(False))
        self.ref=button("+ Add protected library",lambda:self.choose(True))
        self.up=button("Move up",lambda:self.shift(-1))
        self.down=button("Move down",lambda:self.shift(1))
        self.remove=button("Remove",lambda:self.shift(0))
        self.tools=QWidget()
        self.tools.setLayout(row(self.add,self.ref,None,self.up,self.down,self.remove))
        l.addWidget(self.tools)
        self.next=button("Start scan  →",self.start,"primary")
        self.help=label("","sub")
        l.addLayout(row(self.help,None,self.next))
        self.mode.currentIndexChanged.connect(self.modeChanged)
        self.modeChanged()
        review=QWidget()
        self.stack.addWidget(review)
        v=QVBoxLayout(review)
        v.setContentsMargins(0,0,0,0)
        self.summary=label("","heading")
        self.rule=QComboBox()
        self.rule.addItems(RULES)
        self.rule.activated.connect(lambda _:self.apply())
        self.order=QComboBox()
        self.order.addItems(["Most copies","Largest file","Most space recoverable"])
        self.order.activated.connect(self.sort)
        self.undo=button("Undo",self.restore)
        self.history=[]
        self.filter=QLineEdit()
        self.filter.setPlaceholderText("Search names or folders")
        self.filter.textChanged.connect(self.search)
        v.addLayout(row(button("‹  Folders",lambda:self.stack.setCurrentIndex(0)),self.summary,None,self.filter,self.undo,self.order,self.rule))
        self.tip=label("","sub")
        self.tip.setWordWrap(True)
        v.addWidget(self.tip)
        split=self.split=QSplitter()
        self.none=label("No duplicate photos found","big")
        self.none.setAlignment(Qt.AlignmentFlag.AlignCenter)
        v.addWidget(self.none,1)
        v.addWidget(split,1)
        self.tree=QTreeWidget()
        self.tree.setHeaderLabels(["Photo and location","Action","Size"])
        self.tree.header().setStretchLastSection(False)
        self.tree.header().setSectionResizeMode(0,QHeaderView.ResizeMode.Stretch)
        self.tree.setColumnWidth(1,114)
        self.tree.setColumnWidth(2,98)
        self.tree.setUniformRowHeights(False)
        self.tree.itemChanged.connect(self.change)
        self.tree.currentItemChanged.connect(self.showPhoto)
        split.addWidget(self.tree)
        panel=QFrame()
        panel.setObjectName("panel")
        side=QVBoxLayout(panel)
        self.picture=label("")
        self.picture.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.picture.setMinimumSize(200,160)
        self.picture.setSizePolicy(QSizePolicy.Policy.Ignored,QSizePolicy.Policy.Ignored)
        side.addWidget(self.picture,1)
        self.info=label("","sub")
        self.info.setWordWrap(True)
        self.info.setMinimumWidth(0)
        self.info.setSizePolicy(QSizePolicy.Policy.Ignored,QSizePolicy.Policy.Preferred)
        self.info.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
        side.addWidget(self.info)
        self.keep=button("Keep this copy",self.keepOne,"primary")
        side.addWidget(self.keep)
        side.addWidget(button("Open folder",self.openFolder))
        split.addWidget(panel)
        split.setSizes([760,330])
        self.total=label("","heading")
        self.review=button("Review changes  →",self.confirm,"primary")
        v.addLayout(row(self.total,None,self.review))
        self.status=label("","sub")
        self.bar=QProgressBar()
        self.bar.setMaximumWidth(320)
        self.cancel=button("Cancel",self.stop)
        self.page.addLayout(row(self.status,None,self.bar,self.cancel))
        self.busy(False)

    def controls(self,*_):
        i=self.sources.currentRow()
        self.up.setEnabled(i>0)
        self.down.setEnabled(0<=i<len(self.roots)-1)
        self.remove.setEnabled(i>=0)

    def selectMode(self,k):
        if self.mode.currentIndex()==k:self.modeChanged()
        else:self.mode.setCurrentIndex(k)

    def modeChanged(self):
        compare=bool(self.mode.currentIndex())
        if not compare and any(r for _,r in self.roots):
            self.mode.blockSignals(True)
            self.mode.setCurrentIndex(1)
            self.mode.blockSignals(False)
            self.warn("Remove protected folders from this list before switching modes. Your files will stay where they are.")
            compare=True
        for i,b in enumerate(self.modes):
            b.setChecked(i==compare)
        self.ref.setVisible(compare)
        self.firstRef.setVisible(compare)
        self.add.setText("+ Add target" if compare else "+ Add folder")
        self.hint.setText("Keep your library untouched. Only matching photos in target folders can be moved." if compare else "Find identical photos across folders, even when names or formats differ. Subfolders are included.")
        self.refresh()

    def refresh(self):
        self.sources.clear()
        self.sources.setVisible(bool(self.roots))
        self.tools.setVisible(bool(self.roots))
        self.empty.setVisible(not self.roots)
        self.next.setVisible(bool(self.roots))
        compare=self.mode.currentIndex()
        self.prompt.setText("Choose two sides to compare" if compare else "Drop photo folders here")
        self.explain.setText("Add a target to tidy up and a library to protect." if compare else "Or browse your computer to get started.")
        self.first.setText("+ Add target" if compare else "+ Choose folder")
        self.heading.setText("Choose folders" if not self.roots else "Scan folders")
        ready=any(not ref for _,ref in self.roots) and (not compare or any(ref for _,ref in self.roots))
        self.next.setEnabled(bool(ready))
        self.help.setText("Add a protected library to continue." if self.roots and not ready and not any(r for _,r in self.roots) else
                          "Add a target folder to continue." if self.roots and not ready else
                          "Review every match before moving files. Scanning leaves all photos in place.")
        for i,(p,ref) in enumerate(self.roots,1):
            role="Protected library" if ref else ("Target" if compare else f"Folder {i}")
            item=QListWidgetItem(f"{role}     /     {p.name}\n{p}")
            item.setToolTip(str(p))
            self.sources.addItem(item)
        self.controls()

    def dragEnterEvent(self,event):
        if not self.job and self.stack.currentIndex()==0 and event.mimeData().hasUrls():
            event.acceptProposedAction()

    def dropEvent(self,event):
        if self.job or self.stack.currentIndex():return
        for url in event.mimeData().urls():
            if url.isLocalFile() and Path(url.toLocalFile()).is_dir():
                self.addPath(url.toLocalFile(),False)
        event.acceptProposedAction()

    def choose(self,ref):
        path=QFileDialog.getExistingDirectory(self,"Choose a Folder")
        if path:self.addPath(path,ref)

    def addPath(self,path,ref):
            p=Path(path).resolve()
            if any(p.is_relative_to(q) or q.is_relative_to(p) for q,_ in self.roots):
                return self.warn("Choose a separate folder. These paths overlap.")
            self.roots.append((p,ref))
            self.refresh()
            self.sources.setCurrentRow(len(self.roots)-1)

    def shift(self,n):
        i=self.sources.currentRow()
        if i<0:return
        if not n:self.roots.pop(i)
        elif 0<=i+n<len(self.roots):
            self.roots.insert(i+n,self.roots.pop(i))
            i+=n
        self.refresh()
        self.sources.setCurrentRow(min(i,len(self.roots)-1))

    def warn(self,msg):
        QMessageBox.warning(self,"Duplicate Image Cleaner",msg)

    def logs(self):
        d=QDialog(self)
        d.setWindowTitle("Activity")
        d.resize(750,420)
        box=QVBoxLayout(d)
        t=QPlainTextEdit()
        t.setReadOnly(True)
        t.setPlainText("\n\n".join(self.errors) or "No issues reported.")
        box.addWidget(t)
        d.exec()

    def busy(self,b):
        self.stack.setEnabled(not b)
        self.cancel.setVisible(b)
        self.bar.setVisible(b)
        self.bar.setRange(0,0)

    def start(self):
        if any(ref for p,ref in self.roots) and not self.mode.currentIndex():
            return self.warn("Remove reference folders or switch back to Compare Folders to keep them protected.")
        if self.mode.currentIndex() and not any(ref for p,ref in self.roots):
            return self.warn("Add a reference folder.")
        try:validate(self.roots)
        except Exception as e:return self.warn(str(e))
        if not MAGICK:return self.warn("ImageMagick 7 is required.")
        self.errors=[]
        self.launch(scan,list(self.roots))

    def launch(self,fn,*args):
        self.busy(True)
        self.status.setText("Starting…")
        self.job=Worker(fn,args)
        self.job.progress.connect(self.progress)
        self.job.finished.connect(self.finish)
        self.job.start()

    def progress(self,i,n,msg):
        self.status.setText(f"{msg}   ·   {i:,}"+(f" of {n:,}" if n else ""))
        self.bar.setRange(0,n)
        self.bar.setValue(i)

    def stop(self):
        self.job.stop.set()
        self.status.setText("Stopping after the current operation…")

    def finish(self):
        job,self.job=self.job,None
        self.busy(False)
        if job.error:
            self.status.setText(job.error)
            if not job.stop.is_set():self.warn(job.error)
        elif job.fn==scan:
            self.groups,self.errors,n=job.result
            self.status.setText(f"{n:,} images found   ·   {len(self.errors)} issues")
            self.rule.setVisible(not self.mode.currentIndex())
            self.rule.setCurrentIndex(0)
            self.tip.setText("Checked copies will move. Protected library files stay in place." if self.mode.currentIndex() else "Checked copies will move. Select a photo and choose Keep only this copy to swap the retained file.")
            self.filter.clear()
            self.history=[]
            self.split.setVisible(bool(self.groups))
            self.none.setVisible(not self.groups)
            for control in [self.filter,self.order,self.rule,self.undo,self.review]:control.setEnabled(bool(self.groups))
            self.apply(False)
            self.stack.setCurrentIndex(1)
            if not self.groups: self.status.setText(self.status.text()+"   ·   No matches found")
        else:
            n,issues=job.result
            self.errors.extend(issues)
            self.stack.setCurrentIndex(0)
            self.status.setText(("Stopped. " if job.stop.is_set() else "")+f"Moved {n} files. {len(issues)} issues. Scan again to refresh.")
            if issues:self.logs()
        self.log.setText(f"Activity ({len(self.errors)})")

    def remember(self):
        self.history=(self.history+[(self.chosen.copy(),self.lastRule)])[-12:]
        self.undo.setEnabled(True)

    def restore(self):
        if self.history:
            self.chosen,self.lastRule=self.history.pop()
            self.rule.setCurrentIndex(self.lastRule)
            self.sort()

    def apply(self,remember=True):
        if remember and hasattr(self,"lastRule"):self.remember()
        self.lastRule=self.rule.currentIndex()
        self.chosen={x for g in self.groups for x in selection(g,self.lastRule)}
        self.sort()

    def keepOne(self):
        x=self.current()
        if not x or self.mode.currentIndex():return
        self.remember()
        group=next(g for g in self.groups if x in g)
        self.chosen.update(group)
        self.chosen.discard(x)
        self.sort()

    def search(self,*_):
        term=self.filter.text().strip().casefold()
        visible=[]
        for i in range(self.tree.topLevelItemCount()):
            parent=self.tree.topLevelItem(i)
            show=any(term in str(x.path).casefold() for x in parent.group)
            parent.setHidden(not show)
            if show:visible.append(parent)
        if self.groups and not visible:
            self.tree.setCurrentItem(None)
            self.picture.setText("No matches for this search")
            self.info.clear()
            self.keep.setEnabled(False)
        elif visible:
            cur=self.tree.currentItem()
            if not cur or (cur.parent() or cur) not in visible:self.tree.setCurrentItem(visible[0].child(0))
        self.updateTotals()

    def sort(self):
        key=[len,lambda g:max(x.state[2] for x in g),lambda g:sum(x.state[2] for x in g if x in self.chosen)][self.order.currentIndex()]
        self.groups.sort(key=key,reverse=True)
        previous=self.current()
        selected=None
        self.tree.blockSignals(True)
        self.tree.clear()
        self.picture.clear()
        self.info.clear()
        for i,g in enumerate(self.groups,1):
            parent=QTreeWidgetItem(self.tree,[f"Group {i:02}    ·    {len(g)} photos"])
            parent.group=g
            parent.setFirstColumnSpanned(True)
            for x in g:
                action="Protected" if x.protected else ("Move" if x in self.chosen else "Keep")
                item=QTreeWidgetItem(parent,[x.path.name+"\n"+str(x.path.parent),action,size(x.state[2])])
                if x==previous:selected=item
                item.photo=x
                item.setToolTip(0,str(x.path))
                if not x.protected:item.setCheckState(0,Qt.CheckState.Checked if x in self.chosen else Qt.CheckState.Unchecked)
            parent.setExpanded(True)
        self.tree.blockSignals(False)
        if self.groups:self.tree.setCurrentItem(selected or self.tree.topLevelItem(0).child(0))
        self.search()

    def updateTotals(self):
        n=len(self.groups)
        self.summary.setText(f"{n:,} group"+("s" if n!=1 else ""))
        suffix=" across all groups" if self.filter.text() else ""
        self.total.setText(f"{len(self.chosen):,} selected{suffix}   ·   {size(sum(x.state[2] for x in self.chosen))}")
        self.review.setEnabled(bool(self.chosen))
        self.undo.setEnabled(bool(self.history))

    def change(self,item,col):
        if col or not hasattr(item,"photo"):return
        x=item.photo
        want=item.checkState(0)==Qt.CheckState.Checked
        if want and all(y==x or y in self.chosen for y in item.parent().group):
            self.tree.blockSignals(True)
            item.setCheckState(0,Qt.CheckState.Unchecked)
            self.tree.blockSignals(False)
            self.status.setText("Each group needs a copy. Use Keep only this copy to switch.")
            return
        self.remember()
        if want:self.chosen.add(x)
        else:self.chosen.discard(x)
        item.setText(1,"Move" if want else "Keep")
        self.updateTotals()

    def current(self):
        item=self.tree.currentItem()
        if item:return item.photo if item.parent() else item.group[0]

    def openFolder(self):
        x=self.current()
        if x:QDesktopServices.openUrl(QUrl.fromLocalFile(str(x.path.parent)))

    def showPhoto(self,*args):
        x=self.current()
        if not x:return
        self.keep.setVisible(not self.mode.currentIndex())
        self.keep.setEnabled(True)
        self.keep.setText("Keep only this copy")
        self.picture.setText("Loading preview…")
        self.info.setText(f"{x.path}\n\n{size(x.state[2])}\nCreated    {date(x.created)}\nModified  {date(x.state[3]/1e9)}")
        self.pending=x
        if not self.thumb:self.nextPreview()

    def nextPreview(self):
        x,self.pending=self.pending,None
        def load(stop,report):
            data=preview(x.path)
            dims=subprocess.check_output([MAGICK,str(x.path)+"[0]","-auto-orient","-format","%wx%h","info:"],creationflags=FLAGS,stderr=subprocess.DEVNULL,timeout=30)
            return data,dims.decode()
        self.thumb=Worker(load,())
        self.thumb.photo=x
        self.thumb.finished.connect(self.loaded)
        self.thumb.start()

    def loaded(self):
        w,self.thumb=self.thumb,None
        if self.pending:return self.nextPreview()
        if w.photo!=self.current():return
        if w.error:return self.picture.setText("Preview unavailable")
        data,dims=w.result
        pix=QPixmap()
        pix.loadFromData(data)
        self.picture.setPixmap(pix.scaled(self.picture.size(),Qt.AspectRatioMode.KeepAspectRatio,Qt.TransformationMode.SmoothTransformation))
        self.info.setText(dims.replace("x"," × ")+" px\n"+self.info.text())

    def confirm(self):
        d=QDialog(self)
        d.setWindowTitle("Review changes")
        d.resize(670,480)
        box=QVBoxLayout(d)
        box.addWidget(label(f"Move {len(self.chosen)} copies   ·   {size(sum(x.state[2] for x in self.chosen))}","big"))
        box.addWidget(label("All selected files are listed below, including any hidden by search.","sub"))
        paths=QListWidget()
        paths.addItems(sorted(str(x.path) for x in self.chosen))
        box.addWidget(paths)
        self.prune=QCheckBox("Permanently remove subfolders left empty",d)
        box.addWidget(self.prune)
        box.addWidget(label("Files are checked again before moving. Changed files are skipped.","sub"))
        cancel=button("Back",d.reject)
        cancel.setDefault(True)
        box.addLayout(row(cancel,None,button("Move to folder…",lambda:d.done(2)),button("Move to trash",d.accept,"primary")))
        result=d.exec()
        if not result:return
        dest=None
        if result==2:
            path=QFileDialog.getExistingDirectory(self,"Choose a separate destination folder")
            if not path:return
            dest=Path(path)
        self.launch(cleanup,self.groups,self.chosen,list(self.roots),dest,self.prune.isChecked())

    def closeEvent(self,event):
        if self.job or self.thumb:
            if self.job:self.stop()
            event.ignore()
            from PyQt6.QtCore import QTimer
            QTimer.singleShot(300,self.close)
        else:event.accept()


from PyQt6.QtGui import QColor, QPainter, QPolygonF
from PyQt6.QtCore import QPointF


class Artwork(QWidget):
    def __init__(self,small):
        super().__init__()
        self.small=small
        self.setFixedSize(42,42) if small else self.setFixedSize(218,140)

    def paintEvent(self,event):
        p=QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setPen(Qt.PenStyle.NoPen)
        p.translate(self.width()/2,self.height()/2)
        if self.small:p.scale(.35,.35)
        p.setBrush(QColor("#9a83fc" if QApplication.instance().property("dark") else "#6950bd"))
        for i in range(12):
            p.drawEllipse(-17,-55,34,48)
            p.rotate(30)
        p.drawEllipse(-40,-40,80,80)
        if not self.small:
            p.rotate(-13)
            p.setBrush(QColor("#ffc59f"))
            p.drawRoundedRect(-72,-47,110,78,15,15)
            p.rotate(22)
            p.translate(17,3)
            p.scale(1.45,1.45)
        p.setBrush(QColor("#f6efff"))
        p.drawRoundedRect(-34,-26,68,52,10,10)
        p.setBrush(QColor("#f89865"))
        p.drawEllipse(8,-20,13,13)
        p.setBrush(QColor("#564196"))
        p.drawPolygon(QPolygonF([QPointF(x,y) for x,y in [(-28,18),(-10,-10),(2,7),(12,-2),(27,18)]]))

def theme(app,scheme):
    dark=scheme==Qt.ColorScheme.Dark
    app.setProperty("dark",dark)
    bg,surf,hero,ink,muted,accent,on,tonal,focus,line=(
        ("#141219","#201e27","#2e293b","#eee9f5","#ccc5d7","#cebaff","#351578","#483b69","#fbb79d","#514c5d")
        if dark else ("#faf8ff","#ffffff","#ede8ff","#201b2c","#5d566a","#6444ac","#ffffff","#e2d7ff","#7048c1","#dcd5e8"))
    app.setStyleSheet(f"""
    QWidget {{background:{bg};color:{ink};font:15px "Segoe UI";}}
    QLabel,QCheckBox {{background:transparent;}}
    QLabel#title {{font-size:23px;font-weight:700;}}
    QLabel#display {{font-size:33px;font-weight:650;}}
    QLabel#big {{font-size:26px;font-weight:650;}}
    QLabel#heading {{font-size:17px;font-weight:600;}}
    QLabel#sub {{color:{muted};}}
    QPushButton,QComboBox,QLineEdit {{background:{surf};border:1px solid {line};padding:9px 16px;border-radius:20px;font-weight:500;}}
    QPushButton#segment {{background:{hero};border-radius:12px;border-color:transparent;padding:11px 21px;}}
    QPushButton#segment:checked,QPushButton#primary {{background:{accent};color:{on};border:1px solid {accent};border-radius:22px;padding:11px 21px;font-weight:600;}}
    QPushButton:hover,QPushButton#segment:hover {{background:{tonal};color:{ink};}}
    QPushButton#primary:hover {{background:{tonal};color:{ink};}}
    QPushButton:focus,QLineEdit:focus,QComboBox:focus {{border:2px solid {focus};}}
    QPushButton:disabled,QPushButton#primary:disabled {{background:{hero};color:{muted};border-color:{line};}}
    QFrame#hero {{background:{hero};border-radius:36px;}}
    QFrame#panel,QTreeWidget,QListWidget,QPlainTextEdit {{background:{surf};alternate-background-color:{hero};border:none;border-radius:22px;padding:12px;}}
    QHeaderView::section {{background:{surf};color:{muted};border:none;padding:8px;}}
    QListWidget::item,QTreeWidget::item {{padding:10px 4px;border-radius:8px;}}
    QTreeWidget::item:has-children {{background:{hero};color:{ink};}}
    QTreeWidget::item:selected,QListWidget::item:selected {{background:{tonal};color:{ink};}}
    QProgressBar::chunk {{background:{accent};}}
    QCheckBox::indicator,QTreeWidget::indicator {{width:19px;height:19px;}}
    """)
    for w in app.allWidgets():
        if isinstance(w,Artwork):w.update()

def application():
    app=QApplication(sys.argv)
    app.setStyle("Fusion")
    hints=app.styleHints()
    theme(app,hints.colorScheme())
    hints.colorSchemeChanged.connect(lambda scheme:theme(app,scheme))
    return app

if __name__=="__main__":
    app=application()
    window=Window()
    window.show()
    sys.exit(app.exec())
