"""Local CPU reader for simple printed label/value schedules. No network or client training."""
import json
import sys
from pathlib import Path
import string
import cv2
import numpy as np

cv2.setNumThreads(1)
VERSION = 'print-v1'
ROOT = Path(__file__).resolve().parents[1] / 'node_modules/.cache/ocr' / VERSION
LABELS = ['Policy No', 'Policy Number', 'Policy ID', 'Net Premium', 'Gross Premium',
          'Total Payable', 'CGST', 'SGST', 'IGST', 'GST', 'Name', 'Insured Name',
          'Customer Name', 'Agent Name', 'Proposal No', 'Previous Policy No',
          'OD Premium', 'TP Premium', 'Amount Paid', 'Sum Insured', 'IDV']
NAMES = {'Name','Insured Name','Customer Name','Agent Name'}
ALPHABETS = {'label':LABELS, 'number':string.digits, 'letter':string.ascii_uppercase}

def feature(mask, kind):
    x,y,w,h = cv2.boundingRect(mask)
    if not w or not h:
        raise ValueError('empty crop')
    size = (96,20) if kind == 'label' else (16,24)
    pixels = cv2.resize(mask[y:y+h,x:x+w],size,interpolation=cv2.INTER_AREA)
    return np.float32(pixels.flatten()/255)

def train():
    from PIL import Image, ImageDraw, ImageFont
    ROOT.mkdir(parents=True,exist_ok=True)
    for kind, labels in ALPHABETS.items():
        for stage,fonts in [('svm',['Arial','Verdana']),('knn',['Tahoma','Arial Bold','Times New Roman','Helvetica'])]:
            X,Y = [],[]
            for name in fonts:
                if name == 'Helvetica' and kind != 'letter':
                    continue
                for size in range(26,57,3):
                    font = ImageFont.truetype('/System/Library/Fonts/Helvetica.ttc' if name=='Helvetica' else '/System/Library/Fonts/Supplemental/'+name+'.ttf',size)
                    for target, label in enumerate(labels):
                        text = label+':' if kind=='label' else label
                        im = Image.new('L',(720 if kind=='label' else 90,90))
                        ImageDraw.Draw(im).text((3,3),text,fill=255,font=font)
                        _,binary = cv2.threshold(np.asarray(im),125,255,cv2.THRESH_BINARY)
                        X.append(feature(binary,kind))
                        Y.append(target)
            if stage=='svm':
                model = cv2.ml.SVM_create()
                model.setKernel(cv2.ml.SVM_LINEAR)
            else:
                model = cv2.ml.KNearest_create()
            model.train(np.float32(X),cv2.ml.ROW_SAMPLE,np.int32(Y))
            model.save(str(ROOT / f'{kind}-{stage}.xml'))
            print(kind,stage,len(X))
    (ROOT/'labels.json').write_text(json.dumps(ALPHABETS))

def runs(active):
    return np.flatnonzero(np.diff(np.pad(active.astype(int),1))).reshape(-1,2)

def read_page(image):
    if json.loads((ROOT/'labels.json').read_text()) != ALPHABETS:
        raise ValueError('retrain models')
    models = {}
    def classify(kind,crops,stage):
        key = (kind,stage)
        if key not in models:
            loader = cv2.ml.SVM_load if stage=='svm' else cv2.ml.KNearest_load
            models[key] = loader(str(ROOT / f'{kind}-{stage}.xml'))
        X = np.float32([feature(c,kind) for c in crops])
        if stage=='svm':
            predictions = models[key].predict(X)[1]
        else:
            _,predictions,_,distances = models[key].findNearest(X,3)
            if np.max(distances[:,0])/X.shape[1] > (0.178 if kind=='label' else 0.15):
                return None
        return ''.join(ALPHABETS[kind][int(i)] for i in predictions.flatten())

    def read_line(row,stage):
        blobs = runs(row.any(axis=0))
        height = len(row)
        cuts = np.flatnonzero(blobs[1:,0]-blobs[:-1,1] >= .32*height)
        if len(blobs)>160 or not len(cuts):
            return None
        for cut in cuts[::-1][:5]:
            end = blobs[cut,1]
            # Require two separate dots near the right edge of the label.
            colon = row[:,max(0,end-round(.12*height)):end]
            if len(runs(colon.any(axis=1))) != 2:
                continue
            label = classify('label',[row[:,:end]],stage)
            if not label:
                return None
            kind = 'letter' if label in NAMES else 'number'
            parts = blobs[cut+1:]
            if not len(parts) or len(parts)>80:
                return None
            crops = [row[:,x:r] for x,r in parts]
            if kind=='letter':
                region = row[:,end:]
                count,indices,stats,_ = cv2.connectedComponentsWithStats(region)
                order = sorted(range(1,count), key=lambda i:stats[i,0])
                parts = np.array([(stats[i,0],stats[i,0]+stats[i,2]) for i in order])
                crops = [np.uint8(indices[:,x:r]==i)*255 for i,(x,r) in zip(order,parts)]
            if any(c.any(axis=1).sum()<.62*height or c.shape[1] > height*1.2 for c in crops):
                return None
            if kind=='number' and any(c.shape[1]<.2*height for c in crops):
                return None
            value = classify(kind,crops,stage)
            if not value:
                return None
            gaps = parts[1:,0]-parts[:-1,1]
            if kind=='letter':
                value = ''.join((' ' if i and gaps[i-1]>.26*height else '')+ch for i,ch in enumerate(value))
            elif np.any(gaps>.4*height):
                return None
            return label,value
        return None

    lines = []
    rejected = 0
    for y,b in runs((image<150).any(axis=1)):
        if b-y < 10:
            continue
        if len(lines)+rejected >= 150:
            raise ValueError('too many lines')
        first = read_line(np.uint8(image[y:b]<150)*255,'svm')
        other = read_line(np.uint8(image[y:b]<110)*255,'knn')
        if first and first==other:
            lines.append(dict(label=first[0],value=first[1],y=int(y),bottom=int(b)))
        else:
            rejected += 1
    return dict(version=VERSION,lines=lines,unreadLines=rejected,height=image.shape[0])

if __name__=='__main__':
    if sys.argv[1]=='train':
        train()
    else:
        image = cv2.imdecode(np.frombuffer(sys.stdin.buffer.read(8000000),np.uint8),0)
        print(json.dumps(read_page(image)))
